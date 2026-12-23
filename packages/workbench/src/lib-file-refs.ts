/**
 * Project file references in reply text, following the CCD conventions: inline code such as
 * `src/app.tsx:12` or `D:\repo\docs\a.md`, and Markdown link targets such as `docs/a.md#L3-L9`
 * or `file:///D:/repo/a.md`. Detection is lexical; the Owner preview resolves and authorizes.
 */
export type FileRef = { path: string; line?: number; endLine?: number };

const WORD = String.raw`\p{L}\p{N}\p{M}_`;
const EXTENSION = String.raw`\.\w[\w.-]*`;
const LINES = String.raw`(?::(\d+)(?:-(\d+)|:\d+)?)?`;
// At least one separator and a file extension, so `a.b` or `npm test` stay ordinary code.
const RELATIVE = new RegExp(
  String.raw`^([${WORD}.()[\]@~+-]*(?:[\\/][${WORD}.()[\]@~+-]+)*[\\/][${WORD}()[\]@~+-]*${EXTENSION})${LINES}$`,
  'u',
);
const WINDOWS = new RegExp(
  String.raw`^([A-Za-z]:(?:[\\/][${WORD}.()[\]@~+-]+)*[\\/][${WORD}()[\]@~+-]*${EXTENSION})${LINES}$`,
  'u',
);

function lines(start?: string, end?: string): Omit<FileRef, 'path'> {
  if (!start) return {};
  const line = Number(start);
  if (!end) return { line };
  const other = Number(end);
  return other === line ? { line } : { line: Math.min(line, other), endLine: Math.max(line, other) };
}

export function fileRefFromCode(text: string): FileRef | null {
  const value = text.trim();
  if (!value || value.length > 400 || value.includes('://')) return null;
  const match = WINDOWS.exec(value) ?? RELATIVE.exec(value);
  // A single top-level absolute name ("/etc") is more often a command argument than a file.
  if (!match || /^[\\/][^\\/]+$/.test(match[1])) return null;
  return { path: match[1], ...lines(match[2], match[3]) };
}

/** A file name quoted without its folder, e.g. `ui-file-refs.tsx` or `main.rs:40`. */
export type BareFileRef = { name: string; line?: number; endLine?: number };
const BARE = new RegExp(String.raw`^([${WORD}()[\]@~+-][${WORD}.()[\]@~+-]*\.[A-Za-z0-9]{1,10})${LINES}$`, 'u');

/**
 * Only names with a known file type qualify (so `v1.2` or `a.b` stay code); the caller still
 * has to find the file in the project before showing a chip, which rules out `Node.js`.
 */
export function bareFileRefFromCode(text: string): BareFileRef | null {
  const value = text.trim();
  if (!value || value.length > 255) return null;
  const match = BARE.exec(value);
  if (!match || fileKind(match[1]).glyph === 'plain') return null;
  return { name: match[1], ...lines(match[2], match[3]) };
}

/** A run of ordinary reply text, or a possible file name inside it. */
export type ProsePart = string | { text: string; bare: BareFileRef };

// Not part of a path, an e-mail address or a longer dotted name.
const proseName = (word: string) => new RegExp(
  String.raw`(?<![${word}.~+@/\\)\]-])[${word}][${word}.~+-]*\.[A-Za-z0-9]{1,10}${LINES}(?![A-Za-z0-9_@/\\-]|\.[A-Za-z0-9])`,
  'gu',
);
const PROSE_NAME = proseName(WORD);
const PROSE_ASCII_NAME = proseName('A-Za-z0-9_');

/**
 * Finds file names written without backticks, e.g. a plain list of delivered files. As with
 * `bareFileRefFromCode`, the caller must find the file in the project before showing a chip.
 * Chinese text often touches a name (`改cover.js开头`, `a.ts和b.ts`), so a name that is not found
 * can be split again with `ascii`, which leaves the surrounding characters out.
 */
export function splitProseFileNames(text: string, ascii = false): ProsePart[] {
  const parts: ProsePart[] = [];
  const push = (part: ProsePart) => {
    const last = parts.length - 1;
    if (typeof part === 'string' && typeof parts[last] === 'string') parts[last] += part;
    else if (part !== '') parts.push(part);
  };
  let end = 0;
  for (const match of text.matchAll(ascii ? PROSE_ASCII_NAME : PROSE_NAME)) {
    push(text.slice(end, match.index));
    end = match.index + match[0].length;
    const bare = bareFileRefFromCode(match[0]);
    if (bare) push({ text: match[0], bare });
    else if (ascii) push(match[0]);
    else splitProseFileNames(match[0], true).forEach(push);
  }
  push(text.slice(end));
  return parts;
}

export function fileRefFromHref(href: string): FileRef | null {
  let value = href.trim();
  if (!value || value.startsWith('#') || value.length > 2000) return null;
  const fileUrl = /^file:\/\//i.test(value);
  // Any other scheme is not a project file ("D:" is a drive letter, "a.ts:12" a line suffix).
  if (!fileUrl && /^[a-z][a-z0-9+.-]+:(?!\d+(?:[-:]\d+)?(?:#|$))/i.test(value)) return null;
  if (fileUrl) value = value.slice('file://'.length).replace(/^\/(?=[A-Za-z]:)/, '');
  const hash = value.indexOf('#');
  const fragment = hash < 0 ? '' : value.slice(hash + 1);
  if (hash >= 0) value = value.slice(0, hash);
  try { value = decodeURIComponent(value); } catch { if (fileUrl) return null; }
  const suffix = /:(\d+)(?:-(\d+)|:\d+)?$/.exec(value);
  if (suffix) value = value.slice(0, suffix.index);
  const anchor = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
  if (!value || /\s$/.test(value)) return null;
  return { path: value, ...(suffix ? lines(suffix[1], suffix[2]) : anchor ? lines(anchor[1], anchor[2]) : {}) };
}

export function lineSuffix(ref: FileRef) {
  return ref.line === undefined ? '' : ref.endLine === undefined ? `:${ref.line}` : `:${ref.line}-${ref.endLine}`;
}

export function fileName(path: string) {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

/** The glyph family drawn in a file chip's type icon. */
export type FileGlyph = 'code' | 'markup' | 'data' | 'style' | 'text' | 'image' | 'media' | 'archive' | 'doc' | 'plain';
export type FileKind = { glyph: FileGlyph; /** Hue of the icon, or '' for the neutral text colour. */ color: string };

const KINDS: [RegExp, FileGlyph, string][] = [
  [/^(ts|tsx|mts|cts|d\.ts)$/, 'code', '#3178c6'],
  [/^(js|jsx|mjs|cjs)$/, 'code', '#c9a100'],
  [/^(py|pyi|pyw)$/, 'code', '#1a9387'],
  [/^rs$/, 'code', '#c2532d'],
  [/^go$/, 'code', '#00a2c7'],
  [/^(java|kt|kts|scala|groovy)$/, 'code', '#b07219'],
  [/^(c|h|cc|cpp|cxx|hpp|hh|m|mm)$/, 'code', '#6866d8'],
  [/^(cs|fs|vb)$/, 'code', '#178600'],
  [/^(rb|erb)$/, 'code', '#cc342d'],
  [/^php$/, 'code', '#777bb4'],
  [/^(swift|dart|lua|r|jl|ex|exs|zig|nim)$/, 'code', '#e05d44'],
  [/^(sh|bash|zsh|fish|ps1|psm1|bat|cmd)$/, 'code', '#4a9b2f'],
  [/^(sql|graphql|gql|proto)$/, 'code', '#e07a1f'],
  [/^(html|htm|xhtml|vue|svelte|astro|xml|xsl)$/, 'markup', '#e34c26'],
  [/^(json|jsonc|json5|ndjson|jsonl)$/, 'data', '#c98a00'],
  [/^(ya?ml|toml|ini|cfg|conf|env|properties|lock)$/, 'data', '#6b7a8f'],
  [/^(css|scss|sass|less|styl)$/, 'style', '#d6409f'],
  [/^(md|mdx|markdown|rst|adoc)$/, 'text', '#a05bc8'],
  [/^(txt|log|csv|tsv)$/, 'text', ''],
  [/^(png|jpe?g|gif|webp|svg|ico|bmp|avif|tiff?|heic)$/, 'image', '#2f9e6e'],
  [/^(mp3|wav|ogg|flac|m4a|aac|mp4|webm|mov|mkv|avi)$/, 'media', '#d9468c'],
  [/^(zip|tar|gz|tgz|bz2|xz|7z|rar)$/, 'archive', '#9a7b4f'],
  [/^(pdf)$/, 'doc', '#d93025'],
  [/^(docx?|rtf|odt)$/, 'doc', '#2b5797'],
  [/^(xlsx?|ods)$/, 'doc', '#1f7a45'],
  [/^(pptx?|odp)$/, 'doc', '#c4471f'],
];

/** Picks the chip icon for a path from its extension, as CCD's file chips do. */
export function fileKind(path: string): FileKind {
  const name = fileName(path).toLowerCase();
  const extension = name.endsWith('.d.ts') ? 'd.ts' : /\.([\w-]+)$/.exec(name)?.[1] ?? '';
  if (name === 'dockerfile' || name === 'makefile') return { glyph: 'code', color: '#4a9b2f' };
  for (const [pattern, glyph, color] of KINDS) if (pattern.test(extension)) return { glyph, color };
  return { glyph: 'plain', color: '' };
}

/** `./` and `../` links inside a previewed file resolve against that file's folder. */
export function resolveFrom(directory: string, ref: FileRef): FileRef {
  if (!/^\.\.?[\\/]/.test(ref.path)) return ref;
  const normalizedDir = directory.replaceAll('\\', '/');
  const minParts = /^[A-Za-z]:(?:\/|$)/.test(normalizedDir) || normalizedDir.startsWith('/') ? 1 : 0;
  const parts = normalizedDir ? normalizedDir.split('/') : [];
  for (const part of ref.path.split(/[\\/]/)) {
    if (part === '..') { if (parts.length <= minParts) return ref; parts.pop(); }
    else if (part && part !== '.') parts.push(part);
  }
  return { ...ref, path: parts.join('/') };
}

/** CCD-aligned frontend display caps for huge text previews (50k lines / 2M chars / 100k tab runs). */
export const PREVIEW_DISPLAY_MAX_LINES = 50_000;
export const PREVIEW_DISPLAY_MAX_CHARS = 2_000_000;
export const PREVIEW_DISPLAY_MAX_TAB_RUNS = 100_000;

function isControlBreak(code: number): boolean {
  return (code <= 31 && code !== 9) || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
}

/**
 * Truncate an oversized text file to its leading portion for smooth rendering,
 * matching CCD's leading-slice cap without splitting a UTF-16 surrogate pair.
 */
export function truncatePreviewText(
  text: string,
  maxLines = PREVIEW_DISPLAY_MAX_LINES,
  maxChars = PREVIEW_DISPLAY_MAX_CHARS,
  maxTabRuns = PREVIEW_DISPLAY_MAX_TAB_RUNS,
): { text: string; truncated: boolean } {
  const limit = text.length > maxChars ? Math.max(0, Math.floor(maxChars)) : text.length;
  let lineCount = 0;
  let tabRuns = 0;
  let index = 0;
  while (index < limit) {
    const code = text.charCodeAt(index);
    if (code === 9) {
      tabRuns += 1;
      if (tabRuns > maxTabRuns) return { text: text.slice(0, index), truncated: true };
      do index += 1; while (index < limit && text.charCodeAt(index) === 9);
    } else if (isControlBreak(code)) {
      const next = code === 13 && index + 1 < limit && text.charCodeAt(index + 1) === 10 ? index + 2 : index + 1;
      lineCount += 1;
      if (lineCount === maxLines) {
        const end = next === text.length ? text.length : index;
        return { text: text.slice(0, end), truncated: end < text.length };
      }
      index = next;
    } else {
      index += 1;
    }
  }
  if (limit === text.length) return { text, truncated: false };
  const lastCode = limit > 0 ? text.charCodeAt(limit - 1) : 0;
  const safeEnd = lastCode >= 0xd800 && lastCode <= 0xdbff ? limit - 1 : limit;
  return { text: text.slice(0, safeEnd), truncated: true };
}
