import * as fs from 'node:fs/promises';
import type { Host } from '../../p0-host/src/host.ts';
import type { ReplyImageSnapshot } from '../../contracts/src/assistant-output.ts';
import { MAX_OUTPUT_IMAGE_TOTAL_BYTES, outputImageType } from '../../contracts/src/output-image.ts';
import type { Artifacts } from './artifacts.ts';
import { PREVIEW_IMAGE_MAX_BYTES, resolveOwnerFilePath } from './file-preview-read.ts';

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const BACKTICK_FENCE_OPEN = /^ {0,3}(`{3,})[^`]*$/;
const TILDE_FENCE_OPEN = /^ {0,3}(~{3,}).*$/;
const NON_FILE_SCHEME = /^[a-z][a-z0-9+.-]+:(?!\d+(?:[-:]\d+)?(?:#|$))/i;

/** Find the "]" that closes a "[" at `open`, respecting nesting and escapes. */
function bracketEnd(text: string, open: number): number {
  let depth = 0;
  for (let j = open; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '[') depth++;
    else if (text[j] === ']' && --depth === 0) return j;
  }
  return -1;
}

/** Parse "(url \"title\")" right after a link/image label; returns the url and the end index. */
function destination(text: string, at: number): { url: string; end: number } | null {
  if (text[at] !== '(') return null;
  let depth = 0;
  for (let j = at; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '(') depth++;
    else if (text[j] === ')' && --depth === 0) {
      const inner = text.slice(at + 1, j).trim();
      const url = /^<([^>]*)>|^(\S*)/.exec(inner)!;
      return { url: (url[1] ?? url[2] ?? '').trim(), end: j + 1 };
    }
  }
  return null;
}

/**
 * Mirrors workbench `fileRefFromHref`: extracts a local file path from a Markdown
 * image destination (relative path, Windows/POSIX absolute path, or `file://` URL).
 */
export function localFilePathFromMarkdownSrc(src: string): string | null {
  let value = src.trim();
  if (!value || value.startsWith('#') || value.length > 2000) return null;
  const fileUrl = /^file:\/\//i.test(value);
  // Any other scheme is not a local file ("D:" is a drive letter, "a.png:12" a line suffix).
  if (!fileUrl && NON_FILE_SCHEME.test(value)) return null;
  if (fileUrl) value = value.slice('file://'.length).replace(/^\/(?=[A-Za-z]:)/, '');
  const hashIndex = value.indexOf('#');
  if (hashIndex >= 0) value = value.slice(0, hashIndex);
  try {
    value = decodeURIComponent(value);
  } catch {
    if (fileUrl) return null;
  }
  const suffix = /:(\d+)(?:-(\d+)|:\d+)?$/.exec(value);
  if (suffix) value = value.slice(0, suffix.index);
  if (!value || /\s$/.test(value)) return null;
  return value;
}

function scanInlineImageSources(text: string, seen: Set<string>, out: string[]): void {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && PUNCTUATION.test(text[i + 1] ?? '')) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = /^`+/.exec(text.slice(i))![0];
      let searchFrom = i + run.length;
      let found = -1;
      while (searchFrom < text.length) {
        const idx = text.indexOf(run, searchFrom);
        if (idx < 0) break;
        const beforeOk = idx === 0 || text[idx - 1] !== '`';
        const afterOk = text[idx + run.length] !== '`';
        if (beforeOk && afterOk) {
          found = idx;
          break;
        }
        searchFrom = idx + 1;
      }
      if (found >= 0) {
        i = found + run.length;
        continue;
      }
      i += run.length;
      continue;
    }
    if (ch === '!' && text[i + 1] === '[') {
      const end = bracketEnd(text, i + 1);
      const dest = end > 0 ? destination(text, end + 1) : null;
      if (dest) {
        if (dest.url && localFilePathFromMarkdownSrc(dest.url) !== null && !seen.has(dest.url)) {
          seen.add(dest.url);
          out.push(dest.url);
        }
        i = dest.end;
        continue;
      }
    }
    i++;
  }
}

/**
 * Extracts unique local Markdown image `src` destinations in appearance order,
 * skipping fenced code blocks, inline code spans, and non-local URL schemes.
 */
export function extractMarkdownImageSources(markdown: string): string[] {
  if (!markdown || !markdown.includes('![')) return [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const seen = new Set<string>();
  const out: string[] = [];
  const segment: string[] = [];

  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  const flushSegment = () => {
    if (!segment.length) return;
    scanInlineImageSources(segment.join('\n'), seen, out);
    segment.length = 0;
  };

  for (const line of lines) {
    if (fenceChar !== null) {
      const trimmed = line.replace(/^ {0,3}/, '');
      let count = 0;
      while (count < trimmed.length && trimmed[count] === fenceChar) count++;
      if (count >= fenceLen && /^[ \t]*$/.test(trimmed.slice(count))) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const tickFence = BACKTICK_FENCE_OPEN.exec(line);
    if (tickFence) {
      flushSegment();
      fenceChar = '`';
      fenceLen = tickFence[1].length;
      continue;
    }
    const tildeFence = TILDE_FENCE_OPEN.exec(line);
    if (tildeFence) {
      flushSegment();
      fenceChar = '~';
      fenceLen = tildeFence[1].length;
      continue;
    }
    segment.push(line);
  }
  flushSegment();
  return out;
}

/**
 * Snapshots local Markdown images referenced by an assistant turn into immutable
 * project artifacts so later overwrites or deletions never mutate earlier turns.
 */
export async function snapshotReplyImages(options: {
  host: Pick<Host, 'config'>;
  root: string;
  artifacts: Artifacts;
  texts: readonly string[];
  delegateBitmaps?: boolean;
  maxImages?: number;
  maxTotalBytes?: number;
}): Promise<ReplyImageSnapshot[]> {
  const maxImages = options.maxImages ?? 32;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_OUTPUT_IMAGE_TOTAL_BYTES;
  if (maxImages <= 0 || maxTotalBytes <= 0) return [];

  const sources: string[] = [];
  const seen = new Set<string>();
  for (const text of options.texts) {
    for (const src of extractMarkdownImageSources(text)) {
      if (seen.has(src)) continue;
      seen.add(src);
      sources.push(src);
    }
  }

  const snapshots: ReplyImageSnapshot[] = [];
  let totalBytes = 0;
  const maxAttempts = Math.max(maxImages * 4, maxImages);
  let attempts = 0;

  for (const src of sources) {
    if (snapshots.length >= maxImages || attempts >= maxAttempts) break;
    attempts++;
    try {
      const targetPath = localFilePathFromMarkdownSrc(src);
      if (!targetPath) continue;
      // A local provider validates and downsamples the file on demand. Avoid
      // reading the original here before its path and byte budget are checked.
      if (options.delegateBitmaps && /\.(?:png|jpe?g|gif|webp)$/i.test(targetPath)) continue;
      const resolved = await resolveOwnerFilePath(options.root, targetPath);
      const stat = await fs.stat(resolved.filename);
      if (!stat.isFile() || stat.size <= 0 || stat.size > PREVIEW_IMAGE_MAX_BYTES) continue;
      if (totalBytes + stat.size > maxTotalBytes) continue;
      const bytes = await fs.readFile(resolved.filename);
      if (bytes.length <= 0 || bytes.length > PREVIEW_IMAGE_MAX_BYTES) continue;
      if (totalBytes + bytes.length > maxTotalBytes) continue;
      const mimeType = outputImageType(bytes);
      if (!mimeType) continue;
      const info = await options.artifacts.captureImageSnapshot(
        options.host,
        resolved.displayPath,
        bytes,
        mimeType,
      );
      totalBytes += bytes.length;
      snapshots.push({
        src,
        asset: {
          artifact_id: info.id,
          asset_url:
            '/api/v1/attachments/' +
            info.id +
            '?project_id=' +
            encodeURIComponent(options.host.config.workspace.id),
          mime_type: mimeType,
          bytes: bytes.length,
        },
      });
    } catch {
      // One missing, unreadable, or invalid image must never abort snapshotting other images.
    }
  }

  return snapshots;
}
