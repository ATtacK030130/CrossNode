import { parentPort } from 'node:worker_threads';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import type { Stats } from 'node:fs';
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from 'pdfjs-dist/types/src/display/api.js';
import type { DocumentSource, DocumentReadOptions, DocumentReadResult, DocumentFrame } from './documents.ts';

function error(code: string, message: string): never { throw Object.assign(new Error(message), { code }); }
const hash = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
type Parsed = { format: 'pdf'; pdf: PDFDocumentProxy; loading: PDFDocumentLoadingTask } | { format: 'docx' | 'text'; text: string; imageCount: number };
const cache = new Map<string, Parsed>();

function cacheKey(name: string, digest: string) {
  return path.extname(name).toLowerCase() + ':' + digest;
}

// A path and timestamps cannot certify a continuation. Rehash the open file,
// but do not retain another full copy when its parsed result is already resident.
async function hashSource(handle: fs.FileHandle, size: number) {
  const digest = createHash('sha256');
  const chunk = Buffer.allocUnsafe(Math.min(512 * 1024, size || 64 * 1024));
  let bytes = 0;
  for (;;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
    if (!bytesRead) break;
    digest.update(chunk.subarray(0, bytesRead));
    bytes += bytesRead;
  }
  return { digest: 'sha256:' + digest.digest('hex'), bytes };
}

async function sourceBytes(filename: string, cached?: Parsed) {
  const stat = await fs.lstat(filename).catch(() => error('NOT_FOUND', 'The selected local document does not exist.'));
  if (!stat.isFile() || stat.isSymbolicLink()) error('PATH_UNSUPPORTED', 'Select an ordinary local document file.');
  if (path.relative(path.resolve(filename), await fs.realpath(filename)) !== '')
    error('PATH_UNSUPPORTED', 'The document path resolves through a link. Select its authorized original path.');
  const handle = await fs.open(filename, 'r');
  try {
    if (!same(stat, await handle.stat())) error('VERSION_CONFLICT', 'The document changed while opening. Read it again.');
    const body = cached ?? await handle.readFile();
    const version = Buffer.isBuffer(body)
      ? { digest: hash(body), bytes: body.length }
      : await hashSource(handle, stat.size);
    if (!same(stat, await handle.stat()) || !same(stat, await fs.lstat(filename)) ||
        path.relative(path.resolve(filename), await fs.realpath(filename)) !== '')
      error('VERSION_CONFLICT', 'The document changed during reading. Read it again.');
    return { body, stat, ...version };
  } finally { await handle.close(); }
}

async function parse(bytes: Buffer | Parsed, name: string, digest: string): Promise<Parsed> {
  const ext = path.extname(name).toLowerCase(), key = cacheKey(name, digest);
  if (!Buffer.isBuffer(bytes)) {
    cache.delete(key); cache.set(key, bytes);
    return bytes;
  }
  const saved = cache.get(key);
  if (saved) { cache.delete(key); cache.set(key, saved); return saved; }
  let parsed: Parsed;
  if (ext === '.pdf') {
    if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) error('DOCUMENT_PARSE_FAILED', 'This file does not contain a PDF header.');
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const packageRoot = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))).replaceAll('\\', '/');
    const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0,
      standardFontDataUrl: packageRoot + '/standard_fonts/',
      cMapUrl: packageRoot + '/cmaps/', cMapPacked: true,
      wasmUrl: packageRoot + '/wasm/' });
    try { parsed = { format: 'pdf', pdf: await loading.promise, loading }; }
    catch (cause) {
      await loading.destroy().catch(() => {});
      if ((cause as Error).name === 'PasswordException') error('DOCUMENT_PASSWORD_REQUIRED', 'This PDF is password-protected. Provide an unlocked copy for reading.');
      error('DOCUMENT_PARSE_FAILED', 'This PDF could not be parsed; check whether the file is damaged.');
    }
  } else if (ext === '.docx') {
    const mammoth = (await import('mammoth')).default;
    let imageCount = 0;
    try {
      const converted = await mammoth.convertToHtml({ buffer: bytes }, {
        externalFileAccess: false,
        convertImage: mammoth.images.imgElement(async () => ({ src: '', alt: `Embedded image ${++imageCount}; image pixels are not included in this text read.` })),
      });
      parsed = { format: 'docx', text: converted.value, imageCount };
    } catch { error('DOCUMENT_PARSE_FAILED', 'This Word document could not be parsed. Use a valid .docx file.'); }
  } else if ([
    '.txt', '.md', '.csv', '.tsv', '.json', '.jsonl', '.ndjson', '.xml', '.html', '.htm', '.log',
    '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.svg', '.js', '.mjs', '.cjs', '.jsx',
    '.ts', '.mts', '.cts', '.tsx', '.py', '.rs', '.go', '.java', '.c', '.h', '.cc', '.cpp', '.hpp',
    '.cs', '.rb', '.php', '.swift', '.kt', '.css', '.scss', '.sql', '.sh', '.ps1', '.bat', '.cmd',
    '.tex', '.diff', '.patch', '.rtf',
  ].includes(ext)) {
    try { parsed = { format: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), imageCount: 0 }; }
    catch { error('UNSUPPORTED_MEDIA_TYPE', 'Text documents must use UTF-8 encoding.'); }
    if (parsed.text.includes('\0')) error('UNSUPPORTED_MEDIA_TYPE', 'This is a binary file, not a readable text document.');
  } else error('UNSUPPORTED_MEDIA_TYPE', 'Use a PDF, DOCX or UTF-8 text document.');
  cache.set(key, parsed);
  while (cache.size > 2) {
    const first = cache.keys().next().value!;
    const old = cache.get(first)!; cache.delete(first);
    if (old.format === 'pdf') await old.loading.destroy();
  }
  return parsed;
}

function pageNumbers(value: string | undefined, total: number): number[] {
  if (value === undefined) return Array.from({ length: total }, (_, i) => i + 1);
  if (!/^[1-9]\d*(?:\s*-\s*[1-9]\d*)?(?:\s*,\s*[1-9]\d*(?:\s*-\s*[1-9]\d*)?)*$/.test(value.trim()))
    error('INVALID_REQUEST', 'Use PDF page numbers such as "1-3" or "2,5".');
  const selected = new Set<number>();
  for (const range of value.split(',')) {
    const [start, end = start] = range.split('-').map(Number);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || end > total)
      error('INVALID_REQUEST', `This document has ${total} pages; the requested page range is outside it.`);
    for (let page = start; page <= end; page++) selected.add(page);
  }
  return [...selected].sort((a, b) => a - b);
}

async function pdfText(pdf: PDFDocumentProxy, numbers: number[], query?: string) {
  const parts: string[] = [];
  for (const number of numbers) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
    if (!query || text.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      parts.push(`[Page ${number}]\n` + (query ? searched(text, query) : text));
  }
  return parts.join('\n\n') || (query ? 'No matching text found.' : '');
}

async function render(pdf: PDFDocumentProxy, numbers: number[], name: string): Promise<DocumentFrame[]> {
  if (numbers.length > 3) error('OUTPUT_LIMIT', 'Read up to three PDF page images per call, using pages:"1-3" and then the next range.');
  const { createCanvas } = await import('@napi-rs/canvas');
  const budget = Math.min(3 * 1024 * 1024, Math.floor(5 * 1024 * 1024 / numbers.length));
  const frames: DocumentFrame[] = [];
  for (const number of numbers) {
    const page = await pdf.getPage(number), original = page.getViewport({ scale: 1 });
    let scale = Math.min(2, 1800 / Math.max(original.width, original.height));
    let frame: DocumentFrame | undefined;
    for (let attempt = 0; attempt < 3 && !frame; attempt++, scale *= 0.65) {
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      const context = canvas.getContext('2d');
      await page.render({ canvas: canvas as never, canvasContext: context as never, viewport }).promise;
      let bytes = await canvas.encode('png'), mime: 'image/png' | 'image/jpeg' = 'image/png';
      if (bytes.length > budget) { bytes = await canvas.encode('jpeg', 85); mime = 'image/jpeg'; }
      if (bytes.length <= budget) frame = { source_path: name, page: number, mime_type: mime,
        image_base64: bytes.toString('base64'), bytes: bytes.length, sha256: hash(bytes), width: canvas.width, height: canvas.height };
    }
    if (!frame) error('OUTPUT_LIMIT', 'This PDF page could not fit the existing image transport budget.');
    frames.push(frame);
  }
  return frames;
}

function searched(content: string, query: string) {
  const needle = query.toLocaleLowerCase(), lower = content.toLocaleLowerCase();
  const matches: string[] = []; let at = 0;
  while ((at = lower.indexOf(needle, at)) !== -1) {
    matches.push(`[Match at character ${at}]\n${content.slice(Math.max(0, at - 250), Math.min(content.length, at + query.length + 500))}`);
    at += needle.length;
  }
  return matches.length ? matches.join('\n\n') : 'No matching text found.';
}

async function read(source: DocumentSource, options: DocumentReadOptions): Promise<DocumentReadResult> {
  const mode = options.mode ?? 'text', offset = options.offset ?? 0, max = options.max_chars ?? 20000;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(max) || max < 1 || max > 64000)
    error('INVALID_REQUEST', 'Document offsets must be nonnegative; max_chars must be between 1 and 64000.');
  if (offset > 0 && !options.expected_hash) error('INVALID_REQUEST', 'Continue a document read with its expected_hash and next_offset.');
  if (options.query !== undefined && !options.query.trim()) error('INVALID_REQUEST', 'Document search needs nonempty text.');
  const cached = options.expected_hash ? cache.get(cacheKey(source.name, options.expected_hash)) : undefined;
  const { body, stat, digest, bytes } = await sourceBytes(source.filename, cached);
  if (options.expected_hash && options.expected_hash !== digest) error('VERSION_CONFLICT', 'The document changed since the earlier read. Start from the current version.');
  const parsed = await parse(body, source.name, digest);
  const result: DocumentReadResult = { name: source.name, format: parsed.format, bytes, hash: digest,
    mode, content: '', content_format: parsed.format === 'docx' ? 'html' : 'text', next_offset: null, truncated: false };
  let content = '', queryApplied = false;
  if (parsed.format === 'pdf') {
    result.total_pages = parsed.pdf.numPages;
    if (mode === 'info') {
      const outline = await parsed.pdf.getOutline();
      const titles: string[] = [];
      const visit = (items: typeof outline, depth = 0) => { for (const item of items ?? []) { titles.push('  '.repeat(depth) + item.title); visit(item.items, depth + 1); } };
      visit(outline);
      content = titles.length ? titles.join('\n') : 'No embedded table of contents. Read a selected page range with mode:"text" or mode:"pages".';
    } else {
      const selected = pageNumbers(options.pages ?? (mode === 'pages' ? '1' : undefined), parsed.pdf.numPages);
      result.pages = selected;
      if (mode === 'pages') result.frames = await render(parsed.pdf, selected, source.name);
      content = await pdfText(parsed.pdf, selected, options.query);
      queryApplied = options.query !== undefined;
      if (!content.replace(/\[Page \d+\]/g, '').trim()) result.guidance = 'No extractable text was found on the selected pages. Use mode:"pages" to view the original page images; OCR has not been performed.';
    }
  } else {
    if (options.pages !== undefined || mode === 'pages') error('UNSUPPORTED_MEDIA_TYPE', 'Page ranges and rendered pages are available for PDFs. Read Word headings and tables with mode:"text".');
    result.image_count = parsed.imageCount;
    content = parsed.text;
    if (mode === 'info' && parsed.format === 'docx') content = [...parsed.text.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/g)].map(match => match[0]).join('\n') || 'No heading styles found. Use mode:"text" to read the document.';
    if (parsed.imageCount) result.guidance = 'Word text and tables are extracted; embedded image placeholders do not contain image pixels. Word page layout is not rendered by this reader.';
  }
  if (options.query && !queryApplied) { content = searched(content, options.query); }
  if (offset > content.length) error('INVALID_REQUEST', 'The continuation offset is outside this document result.');
  const end = Math.min(content.length, offset + max);
  result.content = content.slice(offset, end); result.truncated = end < content.length;
  result.next_offset = result.truncated ? end : null;
  if (!same(stat, await fs.lstat(source.filename)) || path.relative(path.resolve(source.filename), await fs.realpath(source.filename)) !== '')
    error('VERSION_CONFLICT', 'The local document changed during parsing. Read it again.');
  return result;
}

parentPort!.on('message', async ({ source, options }: { source: DocumentSource; options: DocumentReadOptions }) => {
  try { parentPort!.postMessage({ ok: true, result: await read(source, options) }); }
  catch (cause) {
    const failure = cause as Error & { code?: string };
    parentPort!.postMessage({ ok: false, error: { code: failure.code ?? 'DOCUMENT_PARSE_FAILED',
      message: failure.code ? failure.message : 'The local document could not be parsed. Check its format and contents.' } });
  }
});
