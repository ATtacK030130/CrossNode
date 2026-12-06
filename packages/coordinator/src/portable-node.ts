import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createGunzip, gunzipSync } from 'node:zlib';
import { fail } from '../../contracts/src/index.ts';
export interface PortableNodeRelease {
  version: string;
  architecture: 'x64' | 'arm64';
  filename: string;
  sha256: string;
  source: string;
}
export interface PortableNodePackage extends PortableNodeRelease {
  bytes: Buffer;
  node_bytes: Buffer;
  cache_hit?: boolean;
}
export interface PortableNodeOptions {
  /** Injectable for isolated tests and installations with a private application cache. */
  cacheDirectory?: string;
  fetch?: typeof fetch;
  /** Short metadata deadline; archive transfers keep their independent 3 minute timeout. */
  metadataTimeoutMs?: number;
  /** Pin the local fallback to the release already selected for a remote download. */
  release?: PortableNodeRelease;
}
export type RuntimeProgress = {
  phase: string;
  filename?: string;
  transferred_bytes?: number;
  total_bytes?: number | null;
  files_done?: number;
  files_total?: number;
};
export type RuntimeProgressCallback = (progress: RuntimeProgress) => void;
/** Extract one exact regular tar member locally; never execute archive paths or install npm. */
export function extractPortableNode(
  archive: Buffer,
  version: string,
  architecture: 'x64' | 'arm64',
) {
  if (!/^v24\.\d+\.\d+$/.test(version)) fail('NODE_ARCHIVE_INVALID', 'Unexpected Node.js version.');
  let tar: Buffer;
  try {
    tar = gunzipSync(archive, { maxOutputLength: 384 * 1024 * 1024 });
  } catch {
    fail('NODE_ARCHIVE_INVALID', 'Invalid or oversized official runtime archive.');
  }
  const expected = 'node-' + version + '-linux-' + architecture + '/bin/node';
  let executable: Buffer | undefined;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const value = (from: number, length: number) =>
      header
        .subarray(from, from + length)
        .toString('ascii')
        .replace(/\0.*$/s, '');
    const rawSize = value(124, 12).trim(),
      rawChecksum = value(148, 8).trim();
    if (!/^[0-7]+$/.test(rawSize) || !/^[0-7]+$/.test(rawChecksum))
      fail('NODE_ARCHIVE_INVALID', 'Invalid official archive header.');
    const size = parseInt(rawSize, 8),
      checksum = header.reduce(
        (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
        0,
      );
    if (parseInt(rawChecksum, 8) !== checksum || offset + 512 + size > tar.length)
      fail('NODE_ARCHIVE_INVALID', 'Invalid official archive checksum or size.');
    const prefix = value(345, 155),
      name = (prefix ? prefix + '/' : '') + value(0, 100);
    if (name === expected) {
      if (executable || ![0, 48].includes(header[156]) || size < 64 || size > 160 * 1024 * 1024)
        fail('NODE_ARCHIVE_INVALID', 'Expected one regular Node.js executable.');
      executable = Buffer.from(tar.subarray(offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (
    !executable ||
    !executable.subarray(0, 4).equals(Buffer.from([127, 69, 76, 70])) ||
    executable[4] !== 2 ||
    executable[5] !== 1 ||
    executable.readUInt16LE(18) !== (architecture === 'x64' ? 62 : 183)
  )
    fail('NODE_ARCHIVE_INVALID', 'Official archive did not contain the selected Linux executable.');
  return executable;
}
const ARCHIVE_LIMIT = 100 * 1024 * 1024;
const NODE_LIMIT = 160 * 1024 * 1024;
const TAR_LIMIT = 384 * 1024 * 1024;
const METADATA_URL = 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt';

/** Per-user cache, independent of an individual server registration or workspace. */
export function portableNodeCacheDirectory() {
  const base = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.resolve(base, 'Crossnode', 'cache', 'node');
}
function cacheDirectory(options: PortableNodeOptions) {
  return path.resolve(options.cacheDirectory ?? portableNodeCacheDirectory());
}
function validRelease(value: unknown, architecture: 'x64' | 'arm64'): value is PortableNodeRelease {
  if (!value || typeof value !== 'object') return false;
  const r = value as PortableNodeRelease;
  return /^v24\.\d+\.\d+$/.test(r.version) && r.architecture === architecture &&
    /^[a-f0-9]{64}$/.test(r.sha256) &&
    r.filename === `node-${r.version}-linux-${architecture}.tar.gz` &&
    r.source === `https://nodejs.org/dist/${r.version}/${r.filename}`;
}
async function boundedResponse(url: string, limit: number, signal: AbortSignal,
  fetcher: typeof fetch, consume: (chunk: Uint8Array) => Promise<void>, onBytes?: (n: number, total: number | null) => void, timeoutMs = 180000) {
  if (!/^https:\/\/nodejs\.org\/dist\/(?:latest-v24\.x\/SHASUMS256\.txt|v24\.\d+\.\d+\/node-v24\.\d+\.\d+-linux-(?:x64|arm64)\.tar\.gz)$/.test(url))
    fail('INVALID_CONFIG', 'Unexpected runtime download URL.');
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const response = await fetcher(url, { redirect: 'error', signal: timeout });
  if (!response.ok || !response.body) fail('NODE_DOWNLOAD_FAILED', 'Official Node.js download failed.');
  const rawLength = response.headers.get('content-length');
  const total = rawLength && /^\d+$/.test(rawLength) && Number.isSafeInteger(Number(rawLength)) ? Number(rawLength) : null;
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel(timeout.reason).catch(() => {}); };
  timeout.addEventListener('abort', abort, { once: true });
  let received = 0;
  try {
    timeout.throwIfAborted();
    if (total !== null && total > limit) fail('NODE_DOWNLOAD_FAILED', 'Official runtime exceeded its download limit.');
    onBytes?.(0, total);
    for (;;) {
      const part = await reader.read();
      timeout.throwIfAborted();
      if (part.done) break;
      received += part.value.length;
      if (received > limit) fail('NODE_DOWNLOAD_FAILED', 'Official runtime exceeded its download limit.');
      await consume(part.value);
      onBytes?.(received, total);
    }
    if (total !== null && received !== total) fail('NODE_DOWNLOAD_FAILED', 'Official runtime download was incomplete.');
  } finally {
    timeout.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
async function atomicReceipt(directory: string, release: PortableNodeRelease) {
  const temporary = path.join(directory, `.receipt-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, JSON.stringify({ ...release, checked_at: Date.now() }), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, path.join(directory, `latest-linux-${release.architecture}.json`));
  } finally { await fs.unlink(temporary).catch(() => {}); }
}
async function readReceipt(directory: string, architecture: 'x64' | 'arm64') {
  try {
    const filename = path.join(directory, `latest-linux-${architecture}.json`);
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.size > 4096) return undefined;
    const data: unknown = JSON.parse(await fs.readFile(filename, 'utf8'));
    if (!validRelease(data, architecture)) return undefined;
    const { version, architecture: arch, filename: archive, sha256, source } = data;
    const checkedAt = (data as PortableNodeRelease & { checked_at?: number }).checked_at;
    return { release: { version, architecture: arch, filename: archive, sha256, source }, checkedAt };
  } catch { return undefined; }
}

type Flight<T> = { controller: AbortController; promise: Promise<T>; listeners: Set<RuntimeProgressCallback>; users: number; progress?: RuntimeProgress };
const releaseFlights = new Map<string, Flight<PortableNodeRelease>>();
const archiveFlights = new Map<string, Flight<PortableNodePackage>>();
/** One task per cache key. Cancelling a waiter never aborts another server's download. */
function shared<T>(flights: Map<string, Flight<T>>, key: string, signal: AbortSignal,
  callback: RuntimeProgressCallback | undefined, run: (signal: AbortSignal, progress: RuntimeProgressCallback) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let flight = flights.get(key);
  if (!flight) {
    const controller = new AbortController();
    const listeners = new Set<RuntimeProgressCallback>();
    const created: Flight<T> = { controller, listeners, users: 0, promise: undefined as unknown as Promise<T> };
    const progress = (update: RuntimeProgress) => {
      created.progress = update;
      for (const listener of listeners) { try { listener(update); } catch { /* Observers cannot break installation. */ } }
    };
    created.promise = Promise.resolve().then(() => run(controller.signal, progress));
    const release = () => { if (flights.get(key) === created) flights.delete(key); };
    void created.promise.then(release, release);
    flights.set(key, created); flight = created;
  }
  const task = flight;
  task.users++;
  const listener = callback ? (update: RuntimeProgress) => callback(update) : undefined;
  if (listener) {
    task.listeners.add(listener);
    if (task.progress) { try { listener(task.progress); } catch {} }
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener('abort', abort);
      if (listener) task.listeners.delete(listener);
      task.users--;
      if (!task.users) {
        if (flights.get(key) === task) flights.delete(key);
        task.controller.abort();
      }
    };
    const abort = () => { if (!settled) { settled = true; cleanup(); reject(signal.reason); } };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }
    void task.promise.then(value => {
      if (!settled) { settled = true; cleanup(); resolve(value); }
    }, error => {
      if (!settled) { settled = true; cleanup(); reject(error); }
    });
  });
}
/** Reuse recent official metadata for one hour; refresh with a short deadline and keep an offline fallback. */
export async function resolvePortableNodeRelease(architecture: 'x64' | 'arm64', signal: AbortSignal,
  onProgress?: RuntimeProgressCallback, options: PortableNodeOptions = {}): Promise<PortableNodeRelease> {
  const directory = cacheDirectory(options);
  return shared(releaseFlights, directory + ':' + architecture, signal, onProgress, async (signal, report) => {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const prior = await readReceipt(directory, architecture);
    const age = typeof prior?.checkedAt === 'number' ? Date.now() - prior.checkedAt : Infinity;
    if (prior && age >= 0 && age < 60 * 60 * 1000) {
      signal.throwIfAborted();
      report({ phase: 'cached_metadata', filename: prior.release.filename });
      return prior.release;
    }
    let selected: PortableNodeRelease;
    try {
      const chunks: Buffer[] = [];
      await boundedResponse(METADATA_URL, 131072, signal, options.fetch ?? fetch,
        async chunk => { chunks.push(Buffer.from(chunk)); },
        (transferred_bytes, total_bytes) => report({ phase: 'metadata', filename: 'SHASUMS256.txt', transferred_bytes, total_bytes }), options.metadataTimeoutMs ?? 10000);
      const match = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)
        .map(line => line.match(/^([a-f0-9]{64})\s+(node-(v24\.\d+\.\d+)-linux-(x64|arm64)\.tar\.gz)$/))
        .find(m => m?.[4] === architecture);
      if (!match) fail('NODE_DOWNLOAD_FAILED', 'No official Node.js 24 package for this architecture.');
      const [, sha256, filename, version] = match;
      selected = { version, filename, architecture, sha256, source: `https://nodejs.org/dist/${version}/${filename}` };
    } catch (error) {
      signal.throwIfAborted();
      const cached = await readReceipt(directory, architecture);
      if (!cached) throw error;
      report({ phase: 'cached_metadata', filename: cached.release.filename });
      return cached.release;
    }
    signal.throwIfAborted();
    await atomicReceipt(directory, selected);
    return selected;
  });
}
async function verifiedArchive(filename: string, expected: string, signal: AbortSignal): Promise<boolean> {
  try {
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.size < 1 || stat.size > ARCHIVE_LIMIT) return false;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filename, { highWaterMark: 256 * 1024, signal })) hash.update(chunk);
    return hash.digest('hex') === expected;
  } catch (error) { signal.throwIfAborted(); return false; }
}
/** Streaming extraction retains only the selected ELF, never the whole inflated tar. */
async function extractFile(filename: string, release: PortableNodeRelease, signal: AbortSignal) {
  const input = createReadStream(filename, { highWaterMark: 256 * 1024, signal });
  const inflater = createGunzip({ chunkSize: 256 * 1024 });
  input.on('error', error => inflater.destroy(error));
  input.pipe(inflater);
  let output: Buffer | undefined;
  const header = Buffer.alloc(512);
  let headerSize = 0, remaining = 0, padding = 0, outputOffset = 0, decoded = 0;
  let copying = false, ended = false;
  const expected = `node-${release.version}-linux-${release.architecture}/bin/node`;
  try {
    for await (const raw of inflater) {
      signal.throwIfAborted();
      const chunk = raw as Buffer;
      decoded += chunk.length;
      if (decoded > TAR_LIMIT) fail('NODE_ARCHIVE_INVALID', 'Oversized official runtime archive.');
      let offset = 0;
      while (offset < chunk.length && !ended) {
        if (remaining) {
          const n = Math.min(remaining, chunk.length - offset);
          if (copying) { chunk.copy(output!, outputOffset, offset, offset + n); outputOffset += n; }
          remaining -= n; offset += n; continue;
        }
        if (padding) { const n = Math.min(padding, chunk.length - offset); padding -= n; offset += n; continue; }
        const n = Math.min(512 - headerSize, chunk.length - offset);
        chunk.copy(header, headerSize, offset, offset + n); headerSize += n; offset += n;
        if (headerSize < 512) continue;
        headerSize = 0;
        if (header.every(byte => byte === 0)) { ended = true; continue; }
        const field = (start: number, length: number) => header.subarray(start, start + length).toString('ascii').replace(/\0.*$/s, '');
        const rawSize = field(124, 12).trim(), rawChecksum = field(148, 8).trim();
        if (!/^[0-7]+$/.test(rawSize) || !/^[0-7]+$/.test(rawChecksum)) fail('NODE_ARCHIVE_INVALID', 'Invalid archive header.');
        const size = parseInt(rawSize, 8), checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
        if (!Number.isSafeInteger(size) || size > TAR_LIMIT || parseInt(rawChecksum, 8) !== checksum)
          fail('NODE_ARCHIVE_INVALID', 'Invalid archive checksum or size.');
        const prefix = field(345, 155), name = (prefix ? prefix + '/' : '') + field(0, 100);
        copying = name === expected;
        if (copying) {
          if (output || ![0, 48].includes(header[156]) || size < 64 || size > NODE_LIMIT)
            fail('NODE_ARCHIVE_INVALID', 'Expected one regular Node.js executable.');
          output = Buffer.allocUnsafe(size);
        }
        remaining = size; padding = (512 - size % 512) % 512;
      }
    }
    if (remaining || padding || headerSize || !output || outputOffset !== output.length ||
      !output.subarray(0, 4).equals(Buffer.from([127, 69, 76, 70])) || output[4] !== 2 || output[5] !== 1 ||
      output.readUInt16LE(18) !== (release.architecture === 'x64' ? 62 : 183))
      fail('NODE_ARCHIVE_INVALID', 'Official archive did not contain the selected Linux executable.');
    return output;
  } catch (error) {
    signal.throwIfAborted();
    if ((error as { code?: string }).code === 'NODE_ARCHIVE_INVALID') throw error;
    fail('NODE_ARCHIVE_INVALID', 'Invalid official runtime archive.');
  } finally { input.destroy(); inflater.destroy(); }
}
/** Persistent checksum-verified cache. HTTPS metadata and SHA-256, not a GPG verification claim. */
export async function downloadPortableNode(architecture: 'x64' | 'arm64', signal: AbortSignal,
  onProgress?: RuntimeProgressCallback, options: PortableNodeOptions = {}): Promise<PortableNodePackage> {
  try {
    signal.throwIfAborted();
    const release = options.release ?? await resolvePortableNodeRelease(architecture, signal, onProgress, options);
    if (!validRelease(release, architecture)) fail('NODE_ARCHIVE_INVALID', 'Invalid pinned official runtime release.');
    const directory = cacheDirectory(options);
    const filename = path.join(directory, `${release.filename}.${release.sha256}`);
    return await shared(archiveFlights, filename, signal, onProgress, async (signal, report) => {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const hit = await verifiedArchive(filename, release.sha256, signal);
      let candidate = filename;
      let temporary: string | undefined;
      try {
        if (hit) report({ phase: 'cache_hit', filename: release.filename });
        else {
          temporary = path.join(directory, `.download-${randomUUID()}.tmp`); candidate = temporary;
          const file = await fs.open(temporary, 'wx', 0o600);
          const hash = createHash('sha256');
          try {
            await boundedResponse(release.source, ARCHIVE_LIMIT, signal, options.fetch ?? fetch, async chunk => {
              hash.update(chunk);
              let offset = 0;
              while (offset < chunk.length) { const result = await file.write(chunk, offset, chunk.length - offset); offset += result.bytesWritten; }
            }, (transferred_bytes, total_bytes) => report({ phase: 'downloading', filename: release.filename, transferred_bytes, total_bytes }));
            report({ phase: 'verifying_archive', filename: release.filename });
            if (hash.digest('hex') !== release.sha256) fail('NODE_CHECKSUM_MISMATCH', 'Downloaded Node.js runtime failed its checksum check.');
            await file.sync();
          } finally { await file.close(); }
        }
        signal.throwIfAborted();
        report({ phase: 'extracting', filename: release.filename });
        const node_bytes = await extractFile(candidate, release, signal);
        signal.throwIfAborted();
        if (temporary) { await fs.rename(temporary, filename); temporary = undefined; }
        // Existing adapter contract includes compressed bytes. Concurrent callers share
        // this result; only one archive and ELF buffer are allocated per active cache key.
        const bytes = await fs.readFile(filename, { signal });
        return { ...release, bytes, node_bytes, cache_hit: hit };
      } finally { if (temporary) await fs.unlink(temporary).catch(() => {}); }
    });
  } catch (error) {
    signal.throwIfAborted();
    if (['NODE_CHECKSUM_MISMATCH', 'NODE_ARCHIVE_INVALID'].includes((error as { code?: string }).code ?? '')) throw error;
    fail('NODE_DOWNLOAD_FAILED', 'Official Node.js runtime could not be downloaded. Retry without changing server settings.');
  }
}
