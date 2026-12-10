import http, { type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { fail } from '../../contracts/src/index.ts';
import { inside, relativePath } from '../../p0-host/src/files.ts';
import type { Host } from '../../p0-host/src/host.ts';

type PreviewHost = Pick<Host, 'files' | 'config'>;
type Entry = { host: PreviewHost; server: Server; origin: string; authorize?: () => void };
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
};

/** Translate file URLs into ordinary project paths before creating any listener. */
export async function projectPreviewPath(host: PreviewHost, value: string) {
  let url: URL;
  try { url = new URL(value); } catch { fail('INVALID_REQUEST', 'Invalid project file URL.'); }
  if (url.protocol !== 'file:' || url.hostname || url.username || url.password)
    fail('SCOPE_DENIED', 'File previews require a file URL on the current project execution node.');
  let filename: string;
  try { filename = fileURLToPath(url); } catch { fail('INVALID_REQUEST', 'Invalid project file URL.'); }
  if (!inside(host.files.root, filename))
    fail('SCOPE_DENIED', 'File previews must belong to the current project.');
  const relative = relativePath(path.relative(host.files.root, filename).split(path.sep).join('/'));
  // Reuse the Host policy, including sensitive files and linked path rejection.
  const resolved = await host.files.resolve(relative);
  if (!(await fs.lstat(resolved)).isFile()) fail('PATH_UNSUPPORTED', 'File previews require a regular project file.');
  return { relative, source: url };
}

/** A browser-owned, read-only HTTP view of its project, with normal relative asset URLs. */
export class ProjectFilePreviews {
  private entries = new Map<string, Promise<Entry>>();
  private holders = new Map<string, Set<string>>();

  async ensureServer(
    host: PreviewHost,
    key = host.config.workspace.id,
    authorizeOpen?: () => void,
    holderId?: string,
    authorizeRequest: (() => void) | undefined = authorizeOpen,
  ): Promise<{ origin: string }> {
    authorizeOpen?.();
    if (holderId) {
      let set = this.holders.get(key);
      if (!set) {
        set = new Set();
        this.holders.set(key, set);
      }
      set.add(holderId);
    }
    try {
      let pending = this.entries.get(key);
      if (!pending) {
        pending = this.start(host, authorizeRequest);
        this.entries.set(key, pending);
        void pending.catch(() => {
          if (this.entries.get(key) === pending) this.entries.delete(key);
        });
      }
      const entry = await pending;
      if (this.entries.get(key) !== pending) {
        // Server was closed concurrently while starting; restart for this still-live holder.
        const fresh = this.start(host, authorizeRequest);
        this.entries.set(key, fresh);
        void fresh.catch(() => {
          if (this.entries.get(key) === fresh) this.entries.delete(key);
        });
        const restarted = await fresh;
        if (
          restarted.host.config.workspace.id !== host.config.workspace.id ||
          restarted.host.files.root !== host.files.root
        )
          fail('IDEMPOTENCY_CONFLICT', 'File preview belongs to another project host.');
        return { origin: restarted.origin };
      }
      if (
        entry.host.config.workspace.id !== host.config.workspace.id ||
        entry.host.files.root !== host.files.root
      )
        fail('IDEMPOTENCY_CONFLICT', 'File preview belongs to another project host.');
      if (authorizeRequest) entry.authorize = authorizeRequest;
      return { origin: entry.origin };
    } catch (error) {
      if (holderId) {
        const set = this.holders.get(key);
        set?.delete(holderId);
        if (set && set.size === 0) this.holders.delete(key);
      }
      throw error;
    }
  }

  async open(
    host: PreviewHost,
    value: string,
    key = host.config.workspace.id,
    authorize?: () => void,
    holderId?: string,
    authorizeRequest?: () => void,
  ) {
    authorize?.();
    const { relative, source } = await projectPreviewPath(host, value);
    const { origin } = await this.ensureServer(host, key, authorize, holderId, authorizeRequest ?? authorize);
    const url = new URL('/' + relative.split('/').map(encodeURIComponent).join('/'), origin);
    url.search = source.search;
    url.hash = source.hash;
    return { url: url.href, origin, source_url: source.href, relative_path: relative };
  }

  retainHolder(key: string, holderId: string): boolean {
    if (!this.entries.has(key)) return false;
    let set = this.holders.get(key);
    if (!set) {
      set = new Set();
      this.holders.set(key, set);
    }
    set.add(holderId);
    return true;
  }

  transferHolder(key: string, fromHolderId: string, toHolderId: string): boolean {
    const set = this.holders.get(key);
    if (!set || !set.has(fromHolderId)) return false;
    set.add(toHolderId);
    set.delete(fromHolderId);
    return true;
  }

  holderCount(key: string): number {
    return this.holders.get(key)?.size ?? 0;
  }

  private async start(host: PreviewHost, authorize?: () => void): Promise<Entry> {
    const entry: Entry = { host, server: undefined as unknown as Server, origin: '', authorize };
    const server = http.createServer((request, response) => {
      void (async () => {
        if (request.headers.host !== new URL(entry.origin).host) {
          response.writeHead(403).end(); return;
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return;
        }
        entry.authorize?.();
        // Do not use URL.pathname: URL dot-segment normalization would hide traversal.
        const raw = (request.url ?? '').split(/[?#]/, 1)[0];
        if (!raw.startsWith('/') || raw.startsWith('//')) fail('SCOPE_DENIED', 'Invalid preview path.');
        let decoded: string;
        try { decoded = decodeURIComponent(raw.slice(1)); }
        catch { fail('INVALID_REQUEST', 'Invalid preview path encoding.'); }
        if (decoded.endsWith('/') || !decoded) decoded += 'index.html';
        const relative = relativePath(decoded);
        const filename = await host.files.resolve(relative);
        const before = await fs.lstat(filename);
        if (!before.isFile()) fail('PATH_UNSUPPORTED', 'Preview requires a regular file.');
        const handle = await fs.open(filename, 'r');
        try {
          const opened = await handle.stat();
          if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino)
            fail('VERSION_CONFLICT', 'File identity changed while opening the preview.');
          await host.files.resolve(relative);
          const current = await fs.lstat(filename);
          if (current.dev !== opened.dev || current.ino !== opened.ino)
            fail('VERSION_CONFLICT', 'File identity changed while opening the preview.');
          entry.authorize?.();
          let start = 0, end = opened.size - 1;
          const range = request.headers.range;
          if (range && request.method !== 'HEAD') {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range);
            if (match && (match[1] || match[2])) {
              if (match[1]) { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), end) : end; }
              else start = Math.max(0, opened.size - Number(match[2]));
            } else start = -1;
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= opened.size) {
              response.writeHead(416, { 'Content-Range': `bytes */${opened.size}` }).end(); return;
            }
          }
          const partial = Boolean(range && request.method !== 'HEAD');
          response.writeHead(partial ? 206 : 200, {
            'Content-Type': types[path.extname(relative).toLowerCase()] ?? 'application/octet-stream',
            'Content-Length': opened.size ? end - start + 1 : 0,
            'Accept-Ranges': 'bytes',
            ...(partial ? { 'Content-Range': `bytes ${start}-${end}/${opened.size}` } : {}),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          if (request.method === 'HEAD' || opened.size === 0) response.end();
          else await pipeline(handle.createReadStream({ start, end, autoClose: false }), response);
        } finally { await handle.close(); }
      })().catch((error: { code?: string }) => {
        if (response.headersSent) { response.destroy(); return; }
        const status = error.code === 'NOT_FOUND' ? 404 : error.code === 'INVALID_REQUEST' ? 400 : 403;
        response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(request.method === 'HEAD' ? undefined : 'Project preview file unavailable.');
      });
    });
    entry.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    server.unref();
    const address = server.address();
    if (!address || typeof address === 'string') { server.close(); fail('INVALID_STATE', 'Preview listener did not start.'); }
    entry.origin = `http://127.0.0.1:${address.port}`;
    return entry;
  }

  async close(key: string, holderId?: string) {
    if (holderId !== undefined) {
      const set = this.holders.get(key);
      if (set) {
        set.delete(holderId);
        if (set.size > 0) return;
        this.holders.delete(key);
      } else {
        // Unknown holder for an untracked or already-closed scope; never tear down other holders.
        if (!this.entries.has(key)) return;
      }
    } else {
      this.holders.delete(key);
    }
    const pending = this.entries.get(key);
    if (!pending) return;
    this.entries.delete(key);
    const entry = await pending.catch(() => null);
    if (!entry) return;
    await new Promise<void>((resolve) => {
      entry.server.close(() => resolve());
      entry.server.closeAllConnections();
    });
  }

  async closePrefix(prefix: string) {
    const matching = [...this.entries.keys()].filter((key) => key.startsWith(prefix));
    await Promise.all(matching.map((key) => this.close(key)));
  }

  async closeAll() {
    await Promise.all([...this.entries.keys()].map(key => this.close(key)));
  }
}
