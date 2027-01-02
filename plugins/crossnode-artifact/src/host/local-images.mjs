// Local image RPC. Paths stay on this side of the renderer boundary. Even the
// isolated decoder sees only an immutable, bounded snapshot, never a file URL.
import { constants } from 'node:fs';
import { open, opendir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { verifyLocalPath, verifyProjectRoot } from './path-guard.mjs';
import { createIsolatedBrowserSession, findLocalIsolatedBrowser } from './isolated-browser.mjs';

// Limit one compressed snapshot independently of the decoded pixel budget.
// Transfer at most 1 MiB of base64 per CDP request, even for a 32 MiB input.
const MAX_BYTES = 32 * 1024 * 1024;
const CHUNK_BYTES = 768 * 1024;
const MAX_PIXELS = 24_000_000;
const WINDOWS = process.platform === 'win32';
const fold = name => WINDOWS ? name.toLowerCase() : name;

class ImageFailure extends Error {}

function check(condition, reason = 'denied') {
  if (!condition) throw new ImageFailure(reason);
}

// Never return raw filesystem or decoder exception details to a caller.
function reasonFor(error) {
  if (error instanceof ImageFailure) return error.message;
  if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return 'not_found';
  return 'denied';
}

function localName(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/\.(?:png|jpe?g|webp|gif)$/i.test(value)) return null;
  const normalized = value.replaceAll('\\', '/');
  if (normalized.startsWith('//') || (WINDOWS && normalized.startsWith('/'))) return null;
  const tail = WINDOWS ? normalized.replace(/^[a-z]:\//i, '') : normalized;
  if (/[<>:"|?*\x00-\x1f]/.test(tail)) return null;
  const parts = tail.split('/');
  if (parts.length > 64 || parts.some(p => p !== '.' && (/[. ]$/.test(p) ||
      /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(p)))) return null;
  return normalized;
}

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '' && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
}

// Reject incomplete searches, including unreadable directories. A match seen
// before hitting a limit is not evidence of uniqueness. One walk per batch.
async function uniqueNames(root, names) {
  const matches = new Map();
  const dirs = [root];
  const deadline = performance.now() + 1000;
  let count = 0;
  for (const dir of dirs) {
    check(performance.now() < deadline);
    await verifyLocalPath(dir, false);
    for await (const entry of await opendir(dir)) {
      check(++count <= 10_000 && performance.now() < deadline);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        check(dirs.length < 800);
        dirs.push(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const key = fold(entry.name);
        if (names.has(key)) matches.set(key, matches.has(key) ? null : path.join(dir, entry.name));
      }
    }
  }
  return matches;
}

async function inspect(root, target) {
  check(inside(root, target));
  let dir = root;
  await verifyLocalPath(root, false);
  for (const part of path.relative(root, target).split(path.sep).slice(0, -1)) {
    dir = path.join(dir, part);
    await verifyLocalPath(dir, false); // includes junctions
  }
  const stat = await verifyLocalPath(target, true); // includes hard links
  const actual = await realpath(target);
  // Reconstruct from the canonical root as well: Windows can enable
  // case-sensitive sibling directories even when path.relative folds case.
  check(inside(root, actual) && path.join(root, path.relative(root, actual)) === actual);
  check(stat.size > 0n, 'format');
  check(stat.size <= BigInt(MAX_BYTES), 'too_large');
  return { actual, stat };
}

function sameFile(a, b) {
  check(b.isFile() && b.nlink === 1n && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);
}

async function snapshot(root, { actual, stat }) {
  const file = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const recheck = async () => {
      sameFile(stat, await file.stat({ bigint: true }));
      sameFile(stat, (await inspect(root, actual)).stat);
    };
    await recheck();
    const size = Number(stat.size);
    const buffer = Buffer.alloc(size + 1);
    let n = 0;
    while (n < buffer.length) {
      const { bytesRead } = await file.read(buffer, n, buffer.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    check(n === size);
    await recheck();
    return buffer.subarray(0, size);
  } finally {
    await file.close();
  }
}

function dimensions(width, height) {
  check(width > 0 && height > 0);
  check(width * height <= MAX_PIXELS, 'pixels');
  return [width, height];
}

function jpeg(b) {
  check(b.readUInt16BE(0) === 0xffd8);
  let i = 2;
  for (let segments = 0; i < b.length && b[i++] === 0xff; segments++) {
    check(segments < 4096);
    while (b[i] === 0xff) i++;
    const marker = b[i++];
    const len = b.readUInt16BE(i);
    check(len >= 2 && i + len <= b.length && marker !== 0xda && marker !== 0xd9);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      check(len >= 8);
      return dimensions(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3));
    }
    i += len;
  }
  throw new Error('Invalid JPEG');
}

function gif(b) {
  check(['GIF87a', 'GIF89a'].includes(b.toString('latin1', 0, 6)));
  const canvas = dimensions(b.readUInt16LE(6), b.readUInt16LE(8));
  let i = 13 + (b[10] & 128 ? 3 * (2 << (b[10] & 7)) : 0);
  // Skip extension sub-blocks, then check the first frame as well as the
  // logical screen. Some decoders expand the screen to fit the first frame.
  while (b[i] === 0x21) {
    i += 2;
    while (b[i]) i += 1 + b[i];
    i++;
  }
  check(b[i] === 0x2c);
  const [w, h] = dimensions(b.readUInt16LE(i + 5), b.readUInt16LE(i + 7));
  check(b.readUInt16LE(i + 1) + w <= canvas[0] && b.readUInt16LE(i + 3) + h <= canvas[1]);
  return canvas;
}

function webp(b) {
  check(b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP');
  const end = b.readUInt32LE(4) + 8;
  check(end <= b.length);
  let canvas;
  let frame;
  for (let i = 12, chunks = 0; i + 8 <= end; chunks++) {
    check(chunks < 4096);
    const type = b.toString('latin1', i, i + 4);
    const len = b.readUInt32LE(i + 4);
    const start = i + 8;
    check(start + len <= end);
    if (type === 'VP8X') {
      check(i === 12 && len === 10);
      canvas = dimensions(1 + b.readUIntLE(start + 4, 3), 1 + b.readUIntLE(start + 7, 3));
    } else if (type === 'ANMF') {
      check(canvas && !frame && len >= 16);
      frame = dimensions(1 + b.readUIntLE(start + 6, 3), 1 + b.readUIntLE(start + 9, 3));
      check(frame[0] <= canvas[0] && frame[1] <= canvas[1]);
      i = start + 16;
      continue;
    } else if (type === 'VP8L' || type === 'VP8 ') {
      let size;
      if (type === 'VP8L') {
        check(len >= 5 && b[start] === 0x2f);
        const bits = b.readUInt32LE(start + 1);
        size = dimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
      } else {
        check(len >= 10 && b.readUIntBE(start + 3, 3) === 0x9d012a);
        size = dimensions(b.readUInt16LE(start + 6) & 0x3fff, b.readUInt16LE(start + 8) & 0x3fff);
      }
      const expected = frame ?? canvas ?? size;
      check(expected[0] === size[0] && expected[1] === size[1]);
      return canvas ?? size;
    }
    i = start + len + (len & 1);
  }
  throw new Error('Invalid WebP');
}

function header(b, ext) {
  switch (ext) {
    case '.png':
      check(b.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452');
      return dimensions(b.readUInt32BE(16), b.readUInt32BE(20));
    case '.jpg':
    case '.jpeg': return jpeg(b);
    case '.webp': return webp(b);
    case '.gif': return gif(b);
    default: throw new Error('Unsupported image');
  }
}

// This function runs in a separate sandboxed Chromium process on about:blank.
// No scripts, page content, metadata, URLs or filenames come from the project.
// Decode only the first frame, strip metadata and bound the outgoing RPC too.
async function renderBitmap([w, h], maxSide, maxLength) {
  const bytes = globalThis.imageSnapshot;
  delete globalThis.imageSnapshot;
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes]));
    const { width, height } = bitmap;
    if (!((width === w && height === h) || (width === h && height === w))) return null;
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, maxSide / Math.max(width, height));
    for (let i = 0; i < 5; i++, scale *= 0.7) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/webp', i === 0 ? 0.9 : 0.82);
      if (dataUrl.length <= maxLength) return { dataUrl, width: canvas.width, height: canvas.height };
    }
  } catch {
    // Corrupt, truncated or unsupported bitstream.
  } finally {
    bitmap?.close();
  }
  return null;
}

// The session is private to this service and serialized. Assemble exactly
// one byte buffer in the isolated renderer, dropping it on decode or closing
// the session on transfer failure. Never stringify the entire snapshot.
async function decode(session, bytes, size, side, cap) {
  await session.evaluateForDiagnostics(
    'globalThis.imageSnapshot = new Uint8Array(' + bytes.length + '); true');
  for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
    const part = bytes.subarray(offset, offset + CHUNK_BYTES).toString('base64');
    await session.evaluateForDiagnostics(
      '((s) => globalThis.imageSnapshot.set(Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) :' +
      ' Uint8Array.from(atob(s), c => c.charCodeAt(0)), ' + offset + '))("' + part + '")', 7000);
  }
  const args = JSON.stringify([size, side, cap]);
  return session.evaluateForDiagnostics('(' + renderBitmap.toString() + ')(...' + args + ')', 7000);
}

export async function findImageDecoder(root) {
  // Do not consult PATH, project dependencies or browser-path overrides.
  const candidates = WINDOWS ? [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ] : [
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const candidate of candidates) {
    if (inside(root, candidate) || !findLocalIsolatedBrowser(candidate)) continue;
    const executable = await realpath(candidate).catch(() => null);
    if (!executable || inside(root, executable) || (WINDOWS && fold(candidate) !== fold(executable))) continue;
    return executable;
  }
  return null;
}

async function launch(root, tempDir) {
  const browserExecutable = await findImageDecoder(root);
  check(browserExecutable);
  const session = await createIsolatedBrowserSession({
    browserExecutable, artifactUrl: 'about:blank', proxyUrl: 'http://127.0.0.1:1',
    width: 240, height: 160, tempDir,
  });
  try {
    check(session.getStatus().status === 'ready');
    await session.setPaused({ paused: true });
    return session;
  } catch (err) {
    await session.close();
    throw err;
  }
}

export function createImageService({ projectRoot, tempDir } = {}) {
  // One decode at a time. Do not retain images from the original files.
  const cache = new Map();
  let queue = Promise.resolve();
  let session = null;
  let idleTimer;
  let disposed = false;
  let retrySearchAt = 0;

  async function close() {
    clearTimeout(idleTimer);
    const previous = session;
    session = null;
    await previous?.close();
  }

  async function render(root, file, full, thumbnailSide) {
    const bytes = await snapshot(root, file);
    let size;
    try {
      size = header(bytes, path.extname(file.actual).toLowerCase());
    } catch (err) {
      throw new ImageFailure(reasonFor(err) === 'pixels' ? 'pixels' : 'format');
    }
    const key = thumbnailSide + ':' + createHash('sha256').update(bytes).digest('hex');
    if (!full && cache.has(key)) {
      const hit = cache.get(key);
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    check(!disposed, 'unavailable');
    const side = full ? 2560 : thumbnailSide;
    const cap = full ? 1_900_000 : side === 960 ? 420_000 : side === 320 ? 85_000 : 150_000;
    let result;
    try {
      if (session?.getStatus().status !== 'ready') {
        await close();
        session = await launch(root, tempDir);
      }
      result = await decode(session, bytes, size, side, cap);
    } catch {
      await close();
      throw new ImageFailure('unavailable');
    }
    check(result, 'decode');
    const { dataUrl, width, height } = result;
    check(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
      Math.max(width, height) <= side && typeof dataUrl === 'string' && dataUrl.length <= cap &&
      /^data:image\/webp;base64,UklGR[A-Za-z0-9+/]+=*$/.test(dataUrl), 'decode');
    const image = Object.freeze({ dataUrl, width, height });
    if (!full) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      cache.set(key, image);
    }
    return image;
  }

  async function batch(paths, fullIndex, output, errors, thumbnailSide) {
    check(!disposed, 'unavailable');
    const requestedRoot = await verifyProjectRoot(projectRoot);
    const root = await realpath(requestedRoot);
    check(path.relative(requestedRoot, root) === '');
    const names = new Set(paths.filter(p => p && !p.includes('/')).map(fold));
    let unique;
    if (names.size && performance.now() >= retrySearchAt) {
      try {
        unique = await uniqueNames(root, names);
      } catch {
        // Avoid a fresh full tree walk for each historical reply on large
        // projects. Never cache a positive resolution across requests.
        retrySearchAt = performance.now() + 3000;
      }
    }
    for (const [i, value] of paths.entries()) {
      if (fullIndex !== undefined && fullIndex !== i) continue;
      try {
        check(!disposed, 'unavailable');
        check(value);
        const target = value.includes('/') ? path.resolve(root, value) : unique?.get(fold(value));
        check(target, !unique ? 'unavailable' : target === null ? 'denied' : 'not_found');
        const file = await inspect(root, target);
        output[i] = await render(root, file, fullIndex !== undefined, thumbnailSide);
      } catch (err) {
        errors[i] = reasonFor(err);
      }
    }
    return output;
  }

  function preview(paths, options) {
    const fullIndex = options?.fullIndex;
    if (!Array.isArray(paths)) return Promise.resolve([]);
    const output = Array(paths.length).fill(null);
    const errors = Array.isArray(options?.errors) ? options.errors : [];
    errors.length = paths.length;
    errors.fill(null);
    if (fullIndex !== undefined && (!Number.isInteger(fullIndex) || fullIndex < 0 || fullIndex >= paths.length)) {
      errors.fill('denied');
      return Promise.resolve(output);
    }
    if (!paths.length) return Promise.resolve(output);
    const requested = paths.map((p, i) => fullIndex === undefined || fullIndex === i ? localName(p) : null);
    const result = queue.then(async () => {
      clearTimeout(idleTimer);
      try {
        const side = [320, 480, 960].includes(options?.thumbnailSide) ? options.thumbnailSide : 480;
        return await batch(requested, fullIndex, output, errors, side);
      } catch (err) {
        if (fullIndex === undefined) errors.fill(reasonFor(err));
        else errors[fullIndex] = reasonFor(err);
        return output;
      } finally {
        if (!disposed && session) {
          idleTimer = setTimeout(() => { queue = queue.then(close); }, 6000);
          idleTimer.unref();
        }
      }
    });
    queue = result.then(() => {});
    return result;
  }

  async function dispose() {
    disposed = true;
    await queue;
    await close();
    cache.clear();
  }

  return { preview, dispose };
}
