import * as fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import { fail } from '../../contracts/src/index.ts';
import { decodeTextBytes, inside, relativePath, type Files } from '../../p0-host/src/files.ts';
import { hash } from '../../p0-host/src/hash.ts';

const images: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.ico': 'image/x-icon', '.bmp': 'image/bmp',
};
const mediaMimeTypes: Record<string, { kind: 'video' | 'audio'; mime: string }> = {
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.mov': { kind: 'video', mime: 'video/quicktime' },
  '.m4v': { kind: 'video', mime: 'video/mp4' },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.ogg': { kind: 'audio', mime: 'audio/ogg' },
  '.m4a': { kind: 'audio', mime: 'audio/mp4' },
  '.flac': { kind: 'audio', mime: 'audio/flac' },
};
/** Only active HTML documents stay isolated in the conversation browser panel (XSS boundary). */
const webKinds = new Set(['.html', '.htm']);

/** Aligned with Claude Code Desktop's SESSION_FILE_MAX_BYTES / SESSION_IMAGE_MAX_BYTES (10 MiB). */
export const PREVIEW_TEXT_MAX_BYTES = 10 * 1024 * 1024;
export const PREVIEW_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const PREVIEW_DOCX_MAX_BYTES = 10 * 1024 * 1024;
export const PREVIEW_DOCX_MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
export const PREVIEW_DOCX_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
export const PREVIEW_DOCX_MAX_ENTRIES = 2_000;
export const PREVIEW_DOCX_MAX_OUTPUT_CHARS = 512 * 1024;

const inflateRawAsync = promisify(inflateRaw);

/**
 * Bound what `mammoth` will unpack from a `.docx`. Declared sizes come first, so an honest oversized
 * file is refused without unpacking it. Declared sizes can lie, so every part is then inflated with
 * its declared size as the hard limit. The layout checks keep this reading the same entries JSZip
 * does: JSZip ignores the entry count, shifts offsets when bytes are prepended, and switches to a
 * ZIP64 directory when any end-record field holds its sentinel.
 */
export async function checkDocxZipBounds(bytes: Buffer): Promise<'ok' | 'too_large' | 'invalid'> {
  const minEocd = 22;
  if (bytes.length < minEocd) return 'invalid';
  const searchStart = Math.max(0, bytes.length - 0xffff - minEocd);
  let eocdOffset = -1;
  for (let i = bytes.length - minEocd; i >= searchStart; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return 'invalid';
  const entryCount = bytes.readUInt16LE(eocdOffset + 10);
  const cdSize = bytes.readUInt32LE(eocdOffset + 12);
  const cdOffset = bytes.readUInt32LE(eocdOffset + 16);
  // Fail closed on ZIP64 sentinel values or absurd entry counts.
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return 'too_large';
  if (entryCount > PREVIEW_DOCX_MAX_ENTRIES) return 'too_large';
  // Disk numbers are 0 and both counts agree in every single-file archive.
  if (bytes.readUInt32LE(eocdOffset + 4) !== 0 || bytes.readUInt16LE(eocdOffset + 8) !== entryCount) return 'invalid';
  if (cdOffset + cdSize !== eocdOffset) return 'invalid';
  let cursor = cdOffset;
  let totalUncompressed = 0;
  const deflated: Array<{ start: number; end: number; size: number }> = [];
  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > eocdOffset || bytes.readUInt32LE(cursor) !== 0x02014b50) return 'invalid';
    const method = bytes.readUInt16LE(cursor + 10);
    const compressed = bytes.readUInt32LE(cursor + 20);
    const local = bytes.readUInt32LE(cursor + 42);
    const uncompressed = bytes.readUInt32LE(cursor + 24);
    const nameLen = bytes.readUInt16LE(cursor + 28);
    const extraLen = bytes.readUInt16LE(cursor + 30);
    const commentLen = bytes.readUInt16LE(cursor + 32);
    if (uncompressed === 0xffffffff || uncompressed > PREVIEW_DOCX_MAX_ENTRY_BYTES) return 'too_large';
    totalUncompressed += uncompressed;
    if (totalUncompressed > PREVIEW_DOCX_MAX_UNCOMPRESSED_BYTES) return 'too_large';
    if (local + 30 > cdOffset) return 'invalid';
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (start + compressed > cdOffset) return 'invalid';
    // Stored parts cannot grow, and JSZip refuses every other method.
    if (method === 8) deflated.push({ start, end: start + compressed, size: uncompressed });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  if (cursor !== eocdOffset) return 'invalid';
  for (const part of deflated) {
    const data = await inflateRawAsync(bytes.subarray(part.start, part.end), {
      maxOutputLength: Math.max(1, part.size),
    }).catch(() => null);
    if (data?.length !== part.size) return 'invalid';
  }
  return 'ok';
}

export type ProjectFilePreview =
  | { kind: 'text'; path: string; bytes: number; content: string; sha256: string; external?: true }
  | { kind: 'image'; path: string; bytes: number; data_url: string; sha256: string; media_kind: 'image'; mime_type: string; external?: true }
  | { kind: 'pdf'; path: string; bytes: number; mime_type: 'application/pdf'; external?: true }
  | { kind: 'media'; path: string; bytes: number; media_kind: 'video' | 'audio'; mime_type: string; external?: true }
  | { kind: 'docx'; path: string; bytes: number; content: string; sha256: string; image_count: number; truncated?: true; external?: true }
  | { kind: 'web'; path: string; bytes: number; file_url: string; media_kind?: 'video' | 'audio'; mime_type?: string; external?: true }
  | { kind: 'unsupported'; path: string; bytes: number; reason: 'binary' | 'too_large'; max_bytes?: number; external?: true };

export type ProjectDirectoryEntry = {
  name: string;
  path: string;
  kind: 'directory' | 'file';
  bytes?: number;
};

export type ProjectDirectoryListing = {
  path: string;
  root: string;
  entries: ProjectDirectoryEntry[];
  truncated: boolean;
};

function normalizeFileInput(input: string) {
  let value = input.trim();
  if (/^file:\/\//i.test(value)) {
    try { value = fileURLToPath(value); } catch { fail('INVALID_REQUEST', 'Invalid file URL.'); }
  }
  // "/D:/repo/file" is how some tools spell a Windows path in a URL-like form.
  return value.replace(/^\/(?=[A-Za-z]:[\\/])/, '');
}

/**
 * Paths quoted in replies may be relative, absolute inside the project, or file URLs.
 * Anything outside the project root is refused; the Files policy rejects sensitive names.
 */
export function projectRelativePath(root: string, input: string, allowRoot = false) {
  let value = normalizeFileInput(input);
  if (path.win32.isAbsolute(value) || path.posix.isAbsolute(value)) {
    const absolute = path.resolve(value);
    if (!inside(root, absolute) || (!allowRoot && path.relative(root, absolute) === ''))
      fail('SCOPE_DENIED', 'This file is outside the current project.');
    value = path.relative(root, absolute);
  }
  const normalized = value.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
  if (allowRoot) {
    const trimmed = normalized.replace(/\/+$/, '');
    if (trimmed === '' || trimmed === '.') return '';
    return relativePath(trimmed);
  }
  return relativePath(normalized);
}

/**
 * Resolves any local file path requested by the local Owner UI (project-relative, relative
 * traversal, absolute path, or file:// URL). Paths inside the project root keep clean
 * project-relative display paths; paths outside are marked `external: true`.
 */
export async function resolveOwnerFilePath(
  root: string,
  input: string,
): Promise<{ external: false; displayPath: string; filename: string } | { external: true; displayPath: string; filename: string }> {
  const value = normalizeFileInput(input);
  if (!value || /[\x00-\x1f]/.test(value)) {
    fail('INVALID_REQUEST', 'Invalid file path.');
  }
  const candidate =
    path.win32.isAbsolute(value) || path.posix.isAbsolute(value)
      ? path.resolve(value)
      : path.resolve(root, value);
  const filename = await fs.realpath(candidate).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      fail('NOT_FOUND', 'File does not exist: ' + value);
    }
    throw error;
  });
  const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
  if (inside(realRoot, filename)) {
    const rel = path.relative(realRoot, filename).replaceAll('\\', '/');
    if (rel !== '') {
      return { external: false, displayPath: rel, filename };
    }
  }
  return { external: true, displayPath: filename, filename };
}

// Generated, vendored and tool folders: a bare name in a reply means a source file.
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'target', 'out', 'coverage', 'vendor',
  '__pycache__', 'venv', 'bower_components']);
const NAME_COLLATOR = new Intl.Collator();
const INDEX_LIMIT = 50_000;
const INDEX_MAX_ROOTS = 32;
// Idle target. Fresh indexes can exceed it up to the existing 32-root cap.
const INDEX_TARGET_PATHS = 4 * INDEX_LIMIT;
const READDIR_CONCURRENCY = 16;
const LOCATE_RESOLVE_CONCURRENCY = 8;
const DEFAULT_LOCATE_LIMIT = 10;

export const PROJECT_INDEX_TTL_MS = 30_000;
export const LOCATE_BATCH_MAX_NAMES = 100;

type ProjectIndex = { names: Map<string, string[]>; pathCount: number; truncated: boolean };
type CachedProjectIndex = {
  settled: { index: ProjectIndex; completedAt: number } | null;
  inFlight: Promise<ProjectIndex> | null;
};

export type LocateProjectFilesResult = {
  items: Array<{ name: string; matches: string[] }>;
  truncated: boolean;
  stale: boolean;
};

const indexes = new Map<string, CachedProjectIndex>();
let trimTimer: ReturnType<typeof setTimeout> | undefined;
let trimDeadline: number | undefined;

function clearTrimTimer() {
  if (trimTimer !== undefined) {
    clearTimeout(trimTimer);
    trimTimer = undefined;
  }
  trimDeadline = undefined;
}

function settledIndexPaths(): number {
  let paths = 0;
  for (const entry of indexes.values()) {
    paths += entry.settled?.index.pathCount ?? 0;
  }
  return paths;
}

function clearIndexEntry(entry: CachedProjectIndex | undefined) {
  if (!entry) return;
  entry.settled = null;
  entry.inFlight = null;
}

function touchIndexEntry(root: string, entry: CachedProjectIndex) {
  indexes.delete(root);
  indexes.set(root, entry);
  if (indexes.size > INDEX_MAX_ROOTS) {
    for (const oldestKey of indexes.keys()) {
      if (oldestKey === root) continue;
      clearIndexEntry(indexes.get(oldestKey));
      indexes.delete(oldestKey);
      if (indexes.size <= INDEX_MAX_ROOTS) break;
    }
    if (trimTimer !== undefined && settledIndexPaths() <= INDEX_TARGET_PATHS) {
      clearTrimTimer();
    }
  }
}

// Recount the small root map on publication or deferred trim. Keep the same
// inclusive freshness window as getProjectIndex to avoid evicting a hot set.
function trimIndexPaths(now: number, clock: () => number = Date.now) {
  let paths = settledIndexPaths();
  let nextDeadline = Infinity;
  for (const [root, entry] of indexes) {
    if (paths <= INDEX_TARGET_PATHS) break;
    // Keep stale hits available while a shared refresh is in progress.
    if (entry.inFlight || !entry.settled?.index.pathCount) continue;
    const age = now - entry.settled.completedAt;
    if (age <= PROJECT_INDEX_TTL_MS) {
      nextDeadline = Math.min(nextDeadline, entry.settled.completedAt + PROJECT_INDEX_TTL_MS + 1);
      continue;
    }
    paths -= entry.settled.index.pathCount;
    clearIndexEntry(entry);
    indexes.delete(root);
  }
  if (paths <= INDEX_TARGET_PATHS) {
    clearTrimTimer();
    return;
  }
  const deadline = Number.isFinite(nextDeadline) ? nextDeadline : now + PROJECT_INDEX_TTL_MS + 1;
  if (trimTimer === undefined || trimDeadline === undefined || deadline < trimDeadline) {
    clearTrimTimer();
    const currentNow = Date.now();
    const baseNow = currentNow >= now && currentNow <= deadline ? currentNow : now;
    const delay = Math.max(0, deadline - baseNow);
    trimDeadline = deadline;
    trimTimer = setTimeout(() => {
      trimTimer = undefined;
      trimDeadline = undefined;
      trimIndexPaths(Math.max(clock(), deadline), clock);
    }, delay);
    trimTimer.unref();
  }
}

export function invalidateProjectIndex(root?: string) {
  if (root === undefined) {
    clearTrimTimer();
    for (const entry of indexes.values()) {
      clearIndexEntry(entry);
    }
    indexes.clear();
    return;
  }
  const resolved = path.resolve(root);
  const resolvedLower = process.platform === 'win32' ? resolved.toLowerCase() : null;
  for (const key of [...indexes.keys()]) {
    if (
      key === root ||
      key === resolved ||
      (resolvedLower !== null && path.resolve(key).toLowerCase() === resolvedLower)
    ) {
      clearIndexEntry(indexes.get(key));
      indexes.delete(key);
    }
  }
  if (trimTimer !== undefined && settledIndexPaths() <= INDEX_TARGET_PATHS) {
    clearTrimTimer();
  }
}

export function projectIndexCacheStats(): { size: number } {
  return { size: indexes.size };
}

async function readSortedDirectoryEntries(root: string, directory: string): Promise<Dirent[] | null> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(path.join(root, directory), { withFileTypes: true });
  } catch {
    return null;
  }
  const kept: Dirent[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) kept.push(entry);
      continue;
    }
    if (entry.isFile()) kept.push(entry);
  }
  if (kept.length > 1) {
    kept.sort((a, b) => NAME_COLLATOR.compare(a.name, b.name));
  }
  return kept;
}

async function projectIndex(root: string): Promise<ProjectIndex> {
  const names = new Map<string, string[]>();
  let count = 0;
  let truncated = false;
  // Breadth first, so shallow files are listed first and survive the size limit.
  let level = [''];
  while (level.length && !truncated) {
    const next: string[] = [];
    for (let offset = 0; offset < level.length && !truncated; offset += READDIR_CONCURRENCY) {
      const batch = level.slice(offset, offset + READDIR_CONCURRENCY);
      const batchEntries = await Promise.all(
        batch.map((directory) => readSortedDirectoryEntries(root, directory)),
      );
      for (let i = 0; i < batch.length; i++) {
        const entries = batchEntries[i];
        if (!entries) continue;
        const directory = batch[i]!;
        for (const entry of entries) {
          const relative = directory ? directory + '/' + entry.name : entry.name;
          if (entry.isDirectory()) {
            next.push(relative);
            continue;
          }
          if (count === INDEX_LIMIT) {
            truncated = true;
            break;
          }
          count++;
          const key = entry.name.toLowerCase();
          const list = names.get(key);
          if (list) list.push(relative);
          else names.set(key, [relative]);
        }
        if (truncated) break;
      }
    }
    level = next;
  }
  return { names, pathCount: count, truncated };
}

function startIndexScan(
  root: string,
  entry: CachedProjectIndex,
  now: () => number,
): Promise<ProjectIndex> {
  if (entry.inFlight) return entry.inFlight;
  const scan = projectIndex(root).then(
    (index) => {
      if (entry.inFlight === scan && indexes.get(root) === entry) {
        entry.settled = { index, completedAt: now() };
        entry.inFlight = null;
        trimIndexPaths(entry.settled.completedAt, now);
      }
      return index;
    },
    (error) => {
      if (entry.inFlight === scan) {
        entry.inFlight = null;
        if (!entry.settled && indexes.get(root) === entry) {
          indexes.delete(root);
        } else if (entry.settled && indexes.get(root) === entry) {
          trimIndexPaths(now(), now);
        }
      }
      throw error;
    },
  );
  entry.inFlight = scan;
  return scan;
}

async function getProjectIndex(
  root: string,
  now: () => number = Date.now,
): Promise<{ index: ProjectIndex; stale: boolean; refresh: Promise<ProjectIndex> | null }> {
  const entry = indexes.get(root) ?? { settled: null, inFlight: null };
  touchIndexEntry(root, entry);
  if (entry.settled) {
    if (now() - entry.settled.completedAt <= PROJECT_INDEX_TTL_MS) {
      return { index: entry.settled.index, stale: false, refresh: null };
    }
    const refresh = startIndexScan(root, entry, now);
    // Background SWR refresh may go unawaited when stale hits suffice.
    refresh.catch(() => {});
    return { index: entry.settled.index, stale: true, refresh };
  }
  const index = await startIndexScan(root, entry, now);
  return { index, stale: false, refresh: null };
}

function isValidBareFileName(value: string): boolean {
  return Boolean(value) && value.length <= 255 && !/[\\/\0]/.test(value) && value !== '.' && value !== '..';
}

function clampLocateLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_LOCATE_LIMIT;
  return Math.max(1, Math.min(DEFAULT_LOCATE_LIMIT, Math.trunc(limit)));
}

async function resolveLocateCandidates(
  files: Files,
  index: ProjectIndex,
  value: string,
  limit: number,
): Promise<string[]> {
  if (limit <= 0) return [];
  // Windows and macOS names are case-insensitive; elsewhere the case must match.
  const caseless = process.platform === 'win32' || process.platform === 'darwin';
  const candidates = (index.names.get(value.toLowerCase()) ?? [])
    .filter((file) => caseless || path.posix.basename(file) === value);
  const matches: string[] = [];
  for (const file of candidates) {
    try { await files.resolve(file); matches.push(file); } catch { /* sensitive or no longer present */ }
    if (matches.length >= limit) break;
  }
  return matches;
}

/**
 * Project files whose name is exactly `name` (a reply often quotes `app.tsx` without its
 * folder). Shallowest first; each match passes the same Files policy as a preview.
 */
export async function locateProjectFile(
  files: Files,
  name: string,
  options?: { now?: () => number },
) {
  const value = name.trim();
  if (!isValidBareFileName(value))
    fail('INVALID_REQUEST', 'Enter a file name without folders.');
  const now = options?.now ?? Date.now;
  const { index, stale, refresh } = await getProjectIndex(files.root, now);
  let activeIndex = index;
  let matches = await resolveLocateCandidates(files, activeIndex, value, DEFAULT_LOCATE_LIMIT);
  if (matches.length === 0 && stale && refresh) {
    activeIndex = await refresh;
    matches = await resolveLocateCandidates(files, activeIndex, value, DEFAULT_LOCATE_LIMIT);
  }
  return { name: value, matches, truncated: activeIndex.truncated };
}

/**
 * Resolve a batch of bare file names against one shared SWR project index scan.
 * Invalid entries yield empty matches without failing valid siblings in the batch.
 */
export async function locateProjectFiles(
  files: Files,
  names: string[],
  options?: { limit?: number; now?: () => number },
): Promise<LocateProjectFilesResult> {
  if (names.length === 0) {
    return { items: [], truncated: false, stale: false };
  }
  const limit = clampLocateLimit(options?.limit);
  const uniqueRaw: Array<{ raw: string; trimmed: string; valid: boolean }> = [];
  const seenRaw = new Set<string>();
  const uniqueValidTrimmed: string[] = [];
  const seenTrimmed = new Set<string>();
  for (const raw of names) {
    if (seenRaw.has(raw)) continue;
    seenRaw.add(raw);
    const trimmed = raw.trim();
    const valid = isValidBareFileName(trimmed);
    uniqueRaw.push({ raw, trimmed, valid });
    if (valid && !seenTrimmed.has(trimmed)) {
      seenTrimmed.add(trimmed);
      uniqueValidTrimmed.push(trimmed);
    }
  }
  if (uniqueValidTrimmed.length === 0) {
    return {
      items: uniqueRaw.map(({ raw }) => ({ name: raw, matches: [] })),
      truncated: false,
      stale: false,
    };
  }
  const now = options?.now ?? Date.now;
  const { index, stale, refresh } = await getProjectIndex(files.root, now);
  let activeIndex = index;
  let usedStale = stale;

  const resolveBatch = async (targetIndex: ProjectIndex) => {
    const resolvedMatches = new Array<string[]>(uniqueValidTrimmed.length);
    let cursor = 0;
    let anyHit = false;
    const workerCount = Math.min(LOCATE_RESOLVE_CONCURRENCY, uniqueValidTrimmed.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < uniqueValidTrimmed.length) {
          const slot = cursor++;
          const matches = await resolveLocateCandidates(
            files,
            targetIndex,
            uniqueValidTrimmed[slot]!,
            limit,
          );
          resolvedMatches[slot] = matches;
          if (matches.length > 0) anyHit = true;
        }
      }),
    );
    const byTrimmed = new Map<string, string[]>();
    for (let i = 0; i < uniqueValidTrimmed.length; i++) {
      byTrimmed.set(uniqueValidTrimmed[i]!, resolvedMatches[i]!);
    }
    return { byTrimmed, anyHit };
  };

  let resolved = await resolveBatch(activeIndex);
  if (stale && refresh && !resolved.anyHit) {
    activeIndex = await refresh;
    usedStale = false;
    resolved = await resolveBatch(activeIndex);
  }

  return {
    items: uniqueRaw.map(({ raw, trimmed, valid }) => ({
      name: raw,
      matches: valid ? [...(resolved.byTrimmed.get(trimmed) ?? [])] : [],
    })),
    truncated: activeIndex.truncated,
    stale: usedStale,
  };
}

const LIST_LIMIT = 500;

/** List one project directory's immediate subdirectories and regular files, enforcing Files policy. */
export async function listProjectDirectory(files: Files, input = ''): Promise<ProjectDirectoryListing> {
  const relative = projectRelativePath(files.root, input, true);
  const directory = relative ? await files.resolve(relative) : (await files.rootCheck(), files.root);
  const stat = await fs.lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) fail('PATH_UNSUPPORTED', 'Listing requires a directory.');
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const accepted: ProjectDirectoryEntry[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith('.crossnode-write-')) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const entryRelative = relative ? `${relative}/${entry.name}` : entry.name;
    try { relativePath(entryRelative); } catch { continue; }
    let entryStat;
    try { entryStat = await fs.lstat(path.join(directory, entry.name)); } catch { continue; }
    if (entryStat.isSymbolicLink()) continue;
    if (entryStat.isDirectory()) {
      accepted.push({ name: entry.name, path: entryRelative, kind: 'directory' });
    } else if (entryStat.isFile() && entryStat.nlink === 1) {
      accepted.push({ name: entry.name, path: entryRelative, kind: 'file', bytes: entryStat.size });
    }
  }
  accepted.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return {
    path: relative,
    root: files.root,
    entries: accepted.slice(0, LIST_LIMIT),
    truncated: accepted.length > LIST_LIMIT,
  };
}

/** Read-only Owner preview of any local file, using CCD-aligned preview size limits (10 MiB). */
export async function previewProjectFile(files: Files, input: string): Promise<ProjectFilePreview> {
  const resolved = await resolveOwnerFilePath(files.root, input);
  const stat = await fs.stat(resolved.filename);
  if (!stat.isFile()) fail('PATH_UNSUPPORTED', 'Previews require a regular file.');
  const extension = path.extname(resolved.displayPath).toLowerCase();
  const base = {
    path: resolved.displayPath,
    bytes: stat.size,
    ...(resolved.external ? { external: true as const } : {}),
  };
  // Only regular project HTML files open in the isolated browser tab.
  if (!resolved.external && webKinds.has(extension)) {
    const canServeInBrowser = await files.resolve(resolved.displayPath).then(() => true, () => false);
    if (canServeInBrowser) {
      return {
        kind: 'web',
        ...base,
        file_url: pathToFileURL(resolved.filename).href,
      };
    }
  }
  // PDFs and audio/video stream inline through `/api/v1/project-media` (Range 206, no size cap).
  if (extension === '.pdf') {
    if (!resolved.external) {
      const canRead = await files.resolve(resolved.displayPath).then(() => true, () => false);
      if (!canRead) return { kind: 'unsupported', ...base, reason: 'binary' };
    }
    return { kind: 'pdf', ...base, mime_type: 'application/pdf' };
  }
  const media = mediaMimeTypes[extension];
  if (media) {
    if (!resolved.external) {
      const canRead = await files.resolve(resolved.displayPath).then(() => true, () => false);
      if (!canRead) return { kind: 'unsupported', ...base, reason: 'binary' };
    }
    return { kind: 'media', ...base, media_kind: media.kind, mime_type: media.mime };
  }
  if (extension === '.docx') {
    if (stat.size > PREVIEW_DOCX_MAX_BYTES) {
      return { kind: 'unsupported', ...base, reason: 'too_large', max_bytes: PREVIEW_DOCX_MAX_BYTES };
    }
    if (!resolved.external) {
      const canRead = await files.resolve(resolved.displayPath).then(() => true, () => false);
      if (!canRead) return { kind: 'unsupported', ...base, reason: 'binary' };
    }
    const bytes = await fs.readFile(resolved.filename);
    const zipState = await checkDocxZipBounds(bytes);
    if (zipState === 'too_large') {
      return { kind: 'unsupported', ...base, reason: 'too_large', max_bytes: PREVIEW_DOCX_MAX_UNCOMPRESSED_BYTES };
    }
    if (zipState === 'invalid') {
      return { kind: 'unsupported', ...base, reason: 'binary' };
    }
    const sha256 = hash(bytes);
    try {
      const mammothModule = await import('mammoth');
      const mammoth = (mammothModule.default ?? mammothModule) as unknown as {
        convertToMarkdown(input: { buffer: Buffer }, options?: Record<string, unknown>): Promise<{ value: string }>;
        images: { imgElement(fn: () => Promise<{ src: string; alt: string }>): unknown };
      };
      let imageCount = 0;
      const converted = await mammoth.convertToMarkdown(
        { buffer: bytes },
        {
          externalFileAccess: false,
          convertImage: mammoth.images.imgElement(async () => ({
            src: '',
            alt: `Image ${++imageCount}`,
          })),
        },
      );
      // Strip empty-src markdown image tokens so the Markdown renderer never emits broken <img> tags.
      const cleaned = converted.value.replace(/!\[([^\]]*)\]\(\s*\)/g, (_m, alt: string) =>
        alt ? `*[${alt}]*` : '',
      );
      const truncated = cleaned.length > PREVIEW_DOCX_MAX_OUTPUT_CHARS;
      const content = truncated ? cleaned.slice(0, PREVIEW_DOCX_MAX_OUTPUT_CHARS) : cleaned;
      return {
        kind: 'docx',
        ...base,
        bytes: bytes.length,
        sha256,
        content,
        image_count: imageCount,
        ...(truncated ? { truncated: true as const } : {}),
      };
    } catch {
      return { kind: 'unsupported', ...base, reason: 'binary' };
    }
  }
  const maxBytes = images[extension] ? PREVIEW_IMAGE_MAX_BYTES : PREVIEW_TEXT_MAX_BYTES;
  if (stat.size > maxBytes) {
    return { kind: 'unsupported', ...base, reason: 'too_large', max_bytes: maxBytes };
  }
  const bytes = await fs.readFile(resolved.filename);
  const sha256 = hash(bytes);
  if (images[extension]) {
    return {
      kind: 'image',
      ...base,
      sha256,
      media_kind: 'image',
      mime_type: images[extension],
      data_url: `data:${images[extension]};base64,${bytes.toString('base64')}`,
    };
  }
  try {
    const decoded = decodeTextBytes(bytes);
    return { kind: 'text', ...base, bytes: bytes.length, sha256, content: decoded.content };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'PATH_UNSUPPORTED') return { kind: 'unsupported', ...base, reason: 'binary' };
    throw error;
  }
}
