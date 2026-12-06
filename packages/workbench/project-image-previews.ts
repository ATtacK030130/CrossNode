import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { CrossnodeError, fail, toolSchemas } from '../contracts/src/index.ts';
import { inside, relativePath } from '../p0-host/src/files.ts';
import { Media } from '../p0-host/src/media.ts';
import type { Host } from '../p0-host/src/host.ts';

export const projectImagePreviewSchema = z.object({
  project_id: z.string().min(1).max(100),
  path: z.string().min(1).max(4096),
  crop: toolSchemas.images_read.shape.crop,
  view: z.enum(['thumb', 'full']).default('thumb'),
}).strict();
type ImagePreview = { bytes: Buffer; mime_type: string; width: number; height: number };

const MAX_CACHE_ITEMS = 128;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_PENDING = 128;

/** Small owner-only cache and one decode queue, separate from Agent media reads. */
export class ProjectImagePreviews {
  private closed = false;
  private decoders = new Map<Host, Media>();
  private cache = new Map<string, ImagePreview>();
  private inflightLookups = new Map<string, Promise<ImagePreview>>();
  private pending = new Map<string, Promise<ImagePreview>>();
  private tail: Promise<unknown> = Promise.resolve();
  private cacheBytes = 0;

  async read(host: Host, input: string, crop?: { x: number; y: number; width: number; height: number }, view: 'thumb' | 'full' = 'thumb') {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.readOnce(host, input, crop, view);
      } catch (error) {
        if (attempt === 0 && error instanceof CrossnodeError && error.code === 'VERSION_CONFLICT') continue;
        throw error;
      }
    }
    fail('VERSION_CONFLICT', 'Image changed while its preview was loading.');
  }

  private async readOnce(host: Host, input: string, crop?: { x: number; y: number; width: number; height: number }, view: 'thumb' | 'full' = 'thumb') {
    if (this.closed || host.closed) fail('CANCELLED', 'Image preview owner is closed.');
    const lookupKey = JSON.stringify([host.config.workspace.id, input, crop ?? null, view]);
    const inflight = this.inflightLookups.get(lookupKey);
    if (inflight) return inflight;
    const lookup = this.loadOnce(host, input, crop, view);
    this.inflightLookups.set(lookupKey, lookup);
    void lookup.finally(() => {
      if (this.inflightLookups.get(lookupKey) === lookup) this.inflightLookups.delete(lookupKey);
    }).catch(() => {});
    return lookup;
  }

  private async loadOnce(host: Host, input: string, crop?: { x: number; y: number; width: number; height: number }, view: 'thumb' | 'full' = 'thumb') {
    if (this.closed || host.closed) fail('CANCELLED', 'Image preview owner is closed.');
    let relative = input;
    if (path.isAbsolute(input)) {
      if (!inside(host.files.root, input)) fail('SCOPE_DENIED', 'Image previews must belong to this project.');
      relative = path.relative(host.files.root, input).split(path.sep).join('/');
    }
    relative = relativePath(relative);
    const filename = await host.files.resolve(relative), stat = await fs.lstat(filename);
    if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 * 1024)
      fail('OUTPUT_LIMIT', 'Image preview requires a regular image of at most 64 MiB.');
    const key = JSON.stringify([host.config.workspace.id, filename, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, crop ?? null, view]);
    const cached = this.cache.get(key);
    if (cached) { this.cache.delete(key); this.cache.set(key, cached); return cached; }
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= MAX_PENDING) fail('BUSY', 'Image previews are loading. Retry when visible thumbnails finish.');
    const pending = this.tail.then(async () => {
      if (this.closed || host.closed) fail('CANCELLED', 'Image preview owner is closed.');
      let decoder = this.decoders.get(host);
      if (!decoder) {
        decoder = new Media(host.files); this.decoders.set(host, decoder);
        const owned = decoder;
        host.shutdownHooks.add(async () => { this.decoders.delete(host); await owned.close(); });
      }
      let preview: ImagePreview;
      if (view === 'full') preview = await decoder.fullImage(relative, crop);
      else {
        const frame = await decoder.thumbnail(relative, crop);
        preview = { bytes: Buffer.from(frame.image_base64, 'base64'), mime_type: 'image/png', width: frame.width, height: frame.height };
      }
      const current = await fs.lstat(await host.files.resolve(relative));
      if (current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size ||
          current.mtimeMs !== stat.mtimeMs || current.ctimeMs !== stat.ctimeMs)
        fail('VERSION_CONFLICT', 'Image changed while its preview was loading.');
      if (preview.bytes.length > 8 * 1024 * 1024) return preview;
      this.cache.set(key, preview); this.cacheBytes += preview.bytes.length;
      while (this.cache.size > MAX_CACHE_ITEMS || this.cacheBytes > MAX_CACHE_BYTES) {
        const first = this.cache.keys().next().value!;
        this.cacheBytes -= this.cache.get(first)!.bytes.length; this.cache.delete(first);
      }
      return preview;
    });
    this.pending.set(key, pending);
    this.tail = pending.catch(() => {});
    void pending.finally(() => this.pending.delete(key)).catch(() => {});
    return pending;
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([...this.decoders.values()].map(decoder => decoder.close()));
    await this.tail;
    this.decoders.clear(); this.inflightLookups.clear(); this.cache.clear(); this.cacheBytes = 0;
  }
}
