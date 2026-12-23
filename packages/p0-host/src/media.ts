import * as fs from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CrossnodeError, fail, toolSchemas } from '../../contracts/src/index.ts';
import { MAX_IMAGE_BYTES, MAX_MEDIA_IMAGE_BYTES, MAX_MEDIA_TOTAL_BYTES, normalizeToolResult } from '../../mcp-bridge/src/content.ts';
import { Files, relativePath } from './files.ts';
import { hash } from './hash.ts';
import { webpFirstFrame, type WebpFirstFrame } from './webp-first-frame.ts';

type Crop = { x: number; y: number; width: number; height: number };
type Transform = { max_width?: number; max_height?: number; crop?: Crop; detail?: 'auto' | 'original' };
type Format = 'png_pipe' | 'jpeg_pipe' | 'webp_pipe' | 'gif' | 'mov' | 'matroska';
type Source = { path: string; filename: string; handle: fs.FileHandle; stat: Stats; format: Format; files: Files;
  /** Set for animated WebP: decoded from these bytes, then placed on the full canvas. */
  still?: WebpFirstFrame };
const IMAGE_MIME: Partial<Record<Format, string>> = { png_pipe: 'image/png', jpeg_pipe: 'image/jpeg', webp_pipe: 'image/webp', gif: 'image/gif' };
export interface MediaFrame {
  source_path: string; source_width: number; source_height: number;
  mime_type: 'image/png' | 'image/jpeg'; image_base64: string; bytes: number; sha256: string; width: number; height: number;
  crop?: Crop; resized: boolean; max_width?: number;
  requested_timestamp_ms?: number; source_pts_ms?: number;
  detail?: 'auto' | 'original'; encoding?: 'original' | 'lossless' | 'jpeg'; jpeg_qscale?: number;
  original_preserved?: true; source_bytes?: number; scale_x?: number; scale_y?: number; guidance?: string;
}
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
  a.mtimeMs === b.mtimeMs && b.nlink === 1 && b.isFile() && !b.isSymbolicLink();
// A bounded 64-Mpixel source can need up to 256 MiB for one RGBA plane.
const base = ['-hide_banner', '-nostdin', '-threads', '1', '-max_alloc', '268435456'];
const tooLarge = () => fail('OUTPUT_LIMIT', 'Requested image dimensions exceed 8192 pixels per side or 32 megapixels. Use detail:"auto" or a smaller crop in original source coordinates.');

/** Read-only media decoding on the execution node. No shell, input scripts, playlists or network protocols. */
export class Media {
  private files: Files;
  private tools: Partial<{ ffmpeg: string; ffprobe: string }>;
  private selected = new Map<string, string>();
  private closed = false;
  private busy = false;
  private deadline = Infinity;
  private waiting: Array<{ deadline: number; resolve: () => void; reject: (error: CrossnodeError) => void; timer: ReturnType<typeof setTimeout> }> = [];
  private children = new Map<ChildProcess, Promise<unknown>>();
  constructor(files: Files, tools: Partial<{ ffmpeg: string; ffprobe: string }> = {}) {
    this.files = files;
    this.tools = { ffmpeg: tools.ffmpeg ?? process.env.CROSSNODE_FFMPEG_PATH ?? process.env.FFMPEG_PATH,
      ffprobe: tools.ffprobe ?? process.env.CROSSNODE_FFPROBE_PATH ?? process.env.FFPROBE_PATH };
  }
  private check() {
    if (this.closed) fail('CANCELLED', 'Media decoder is closed.');
    if (performance.now() >= this.deadline) fail('MEDIA_TIMEOUT', 'Media reading exceeded the 45-second call budget. Use fewer timestamps or a smaller source.');
  }
  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) fail('CANCELLED', 'Media decoder is closed.');
    const deadline = performance.now() + 45000;
    if (this.busy) {
      if (this.waiting.length >= 64) fail('MEDIA_QUEUE_FULL', 'Too many media reads are waiting. Retry after the current reads finish.');
      await new Promise<void>((resolve, reject) => {
        const waiter = { deadline, resolve, reject, timer: undefined as unknown as ReturnType<typeof setTimeout> };
        waiter.timer = setTimeout(() => {
          const index = this.waiting.indexOf(waiter);
          if (index !== -1) this.waiting.splice(index, 1);
          reject(new CrossnodeError('MEDIA_TIMEOUT', 'Media reading exceeded its 45-second budget while waiting for another read.'));
        }, Math.max(1, deadline - performance.now()));
        waiter.timer.unref();
        this.waiting.push(waiter);
      });
    } else this.busy = true;
    this.deadline = deadline;
    try { this.check(); return await work(); } finally {
      this.deadline = Infinity;
      let next = this.waiting.shift();
      while (next && (this.closed || performance.now() >= next.deadline)) {
        clearTimeout(next.timer);
        next.reject(new CrossnodeError(this.closed ? 'CANCELLED' : 'MEDIA_TIMEOUT', this.closed ? 'Media decoder is closed.' : 'Media reading exceeded its 45-second budget while waiting for another read.'));
        next = this.waiting.shift();
      }
      if (next) { clearTimeout(next.timer); next.resolve(); }
      else this.busy = false;
    }
  }
  private async source(input: string, video: boolean, files: Files = this.files): Promise<Source> {
    this.check();
    const filename = await files.resolve(input), stat = await fs.lstat(filename);
    if (!stat.isFile() || !stat.size) fail('UNSUPPORTED_MEDIA_TYPE', 'Media must be a nonempty regular file.');
    if (!video && stat.size > 128 * 1024 * 1024) fail('OUTPUT_LIMIT', `Image ${input} exceeds the 128 MiB source-file limit. Export a smaller source or use a cropped source.`);
    const handle = await fs.open(filename, 'r');
    try {
      if (!same(stat, await handle.stat())) fail('VERSION_CONFLICT', 'Media identity changed while opening.');
      const head = Buffer.alloc(32), { bytesRead } = await handle.read(head, 0, head.length, 0);
      const bytes = head.subarray(0, bytesRead);
      let format: Format | undefined;
      if (!video) {
        if (bytes.subarray(0, 8).equals(png)) format = 'png_pipe';
        else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) format = 'jpeg_pipe';
        else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') format = 'webp_pipe';
        else if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) format = 'gif';
      } else {
        if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') format = 'mov';
        else if (bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) format = 'matroska';
      }
      if (!format) fail('UNSUPPORTED_MEDIA_TYPE', video ? 'Use an MP4/MOV or WebM/Matroska video container; playlists are unsupported.' : 'Use a PNG, JPEG, WebP or GIF image.');
      const still = format === 'webp_pipe' ? await webpFirstFrame(handle, stat.size) : undefined;
      return { path: relativePath(input), filename, handle, stat, format, files, ...(still ? { still } : {}) };
    } catch (error) { await handle.close(); throw error; }
  }
  private async verify(source: Source) {
    this.check();
    if (await source.files.resolve(source.path) !== source.filename || !same(source.stat, await source.handle.stat()) ||
        !same(source.stat, await fs.lstat(source.filename))) fail('VERSION_CONFLICT', 'Media changed during decoding; read the current file again.');
  }
  private async originalBytes(source: Source) {
    const bytes = Buffer.alloc(source.stat.size);
    let count = 0;
    while (count < bytes.length) {
      this.check();
      const read = await source.handle.read(bytes, count, bytes.length - count, count);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    if (count !== bytes.length) fail('VERSION_CONFLICT', 'Image size changed while reading.');
    await this.verify(source);
    return bytes;
  }
  /** Filters that rebuild the canvas around an animation's first frame, before any crop or scale. */
  private canvas({ still }: Source) {
    if (!still || still.frame.width === still.width && still.frame.height === still.height) return [];
    return ['format=rgba', `pad=${still.width}:${still.height}:${still.frame.x}:${still.frame.y}:color=black@0`];
  }
  private input(source: Source) {
    if (source.still) return ['-protocol_whitelist', 'pipe', '-format_whitelist', 'webp_pipe', '-f', 'webp_pipe', '-i', 'pipe:0'];
    const formatFlags = source.format === 'webp_pipe'
      ? ['-format_whitelist', 'webp_pipe,webp_anim,image2']
      : ['-format_whitelist', source.format, '-f', source.format];
    return ['-protocol_whitelist', 'file,pipe', ...formatFlags,
      '-probesize', '5242880', '-analyzeduration', '5000000',
      ...(source.format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []), '-i', source.filename];
  }
  private async executable(tool: 'ffmpeg' | 'ffprobe') {
    const saved = this.selected.get(tool);
    if (saved) return saved;
    const name = tool + (process.platform === 'win32' ? '.exe' : '');
    const explicit = this.tools[tool];
    const candidates = explicit ? [explicit] : [
      fileURLToPath(new URL('../../../dist/native/media-tools/' + name, import.meta.url)),
      fileURLToPath(new URL('./media-tools/' + name, import.meta.url)),
      ...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).map(entry => entry.replace(/^"|"$/g, ''))
        .filter(entry => path.isAbsolute(entry)).map(entry => path.join(entry, name)),
    ];
    for (const candidate of candidates) {
      this.check();
      if (!path.isAbsolute(candidate)) continue;
      if ((await fs.stat(candidate).catch(() => null))?.isFile()) { this.selected.set(tool, candidate); return candidate; }
    }
    fail('MEDIA_PROCESSOR_UNAVAILABLE', `The execution node cannot find ${tool}. Install FFmpeg or set CROSSNODE_${tool.toUpperCase()}_PATH.`);
  }
  private async run(tool: 'ffmpeg' | 'ffprobe', args: string[], limit: number, stdin?: Buffer) {
    this.check();
    const executable = await this.executable(tool);
    this.check();
    const environment = Object.fromEntries(['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'PATH'].flatMap(key =>
      process.env[key] === undefined ? [] : [[key, process.env[key]!]]));
    const child = spawn(executable, args, { windowsHide: true, shell: false, cwd: path.dirname(executable), env: environment, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    // The decoder may stop reading once it has its frame; its exit code is what counts.
    child.stdin?.on('error', () => {}).end(stdin);
    const pending = new Promise<{ stdout: Buffer; stderr: string }>((resolve, reject) => {
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      let outputBytes = 0, errorBytes = 0, failure: { code: string; message: string } | undefined;
      const stop = (code: string, message: string) => { failure ??= { code, message }; child.kill(); };
      const timeout = Math.max(1, Math.min(30000, this.deadline - performance.now()));
      const timer = setTimeout(() => stop('MEDIA_TIMEOUT', 'Media decoding exceeded its process or 45-second call budget. Use fewer timestamps or a smaller source.'), timeout);
      timer.unref();
      child.stdout!.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > limit) stop('OUTPUT_LIMIT', `Encoded image exceeds the ${limit}-byte transport budget.`);
        else stdout.push(chunk);
      });
      child.stderr!.on('data', (chunk: Buffer) => {
        const room = Math.max(0, 128 * 1024 - errorBytes);
        if (room) stderr.push(chunk.subarray(0, room));
        errorBytes += chunk.length;
        if (errorBytes > 128 * 1024) stop('OUTPUT_LIMIT', 'Media decoder diagnostics exceeded the output limit.');
      });
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(new CrossnodeError(error.code === 'ENOENT' ? 'MEDIA_PROCESSOR_UNAVAILABLE' : 'MEDIA_DECODE_FAILED',
          error.code === 'ENOENT' ? `The execution node cannot find ${tool}. Install FFmpeg or set CROSSNODE_${tool.toUpperCase()}_PATH.` : 'The media decoder could not start.'));
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (this.closed) reject(new CrossnodeError('CANCELLED', 'Media decoding was cancelled by Host shutdown.'));
        else if (failure) reject(new CrossnodeError(failure.code, failure.message));
        else if (code !== 0) reject(new CrossnodeError('MEDIA_DECODE_FAILED', 'FFmpeg could not decode this media file; no image was returned.'));
        else resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString('utf8') });
      });
    });
    this.children.set(child, pending);
    void pending.finally(() => this.children.delete(child)).catch(() => {});
    return pending;
  }
  private frame(bytes: Buffer, mime_type: 'image/png' | 'image/jpeg' = 'image/png') {
    const frame = { mime_type, image_base64: bytes.toString('base64'), bytes: bytes.length, sha256: hash(bytes) };
    const checked = normalizeToolResult('images_read', { data: { frames: [frame] } }).images[0];
    return { ...frame, width: checked.width, height: checked.height };
  }
  private async dimensions(source: Source) {
    if (source.still) return { width: source.still.width, height: source.still.height, alpha: true, duration_ms: undefined };
    const result = await this.run('ffprobe', ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-max_alloc', '67108864',
      ...this.input(source), '-select_streams', 'v:0', '-show_entries', 'stream=width,height,pix_fmt:format=duration', '-of', 'json'], 65536);
    let value: { streams?: Array<{ width?: number; height?: number; pix_fmt?: string }>; format?: { duration?: string } };
    try { value = JSON.parse(result.stdout.toString('utf8')); } catch { fail('MEDIA_DECODE_FAILED', 'Media dimensions were unavailable.'); }
    const width = value.streams?.[0]?.width, height = value.streams?.[0]?.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || !width || !height || width < 0 || height < 0 ||
      width > 16384 || height > 16384 || width * height > 64_000_000) fail('OUTPUT_LIMIT', 'Source dimensions exceed the supported media decoder bound.');
    const seconds = Number(value.format?.duration);
    return { width, height, alpha: /^(?:rgba|bgra|argb|abgr|ya|yuva|gbrap|pal8)/.test(value.streams?.[0]?.pix_fmt ?? ''),
      duration_ms: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined };
  }
  private transform(dimensions: { width: number; height: number }, options: Transform, reduction = 1) {
    const crop = options.crop;
    if (crop && (crop.x + crop.width > dimensions.width || crop.y + crop.height > dimensions.height))
      fail('INVALID_REQUEST', 'Crop lies outside the source image dimensions.');
    const width = crop?.width ?? dimensions.width, height = crop?.height ?? dimensions.height;
    const auto = (options.detail ?? (crop ? 'original' : 'auto')) === 'auto';
    const scale = Math.min(1, (options.max_width ?? width) / width, (options.max_height ?? height) / height,
      ...(auto ? [2560 / Math.max(width, height), Math.sqrt(4_000_000 / (width * height))] : [])) * reduction;
    const resized = scale < 1;
    const outputWidth = Math.max(1, Math.floor(width * scale));
    const outputHeight = Math.max(1, options.max_height !== undefined ? Math.floor(height * scale) : Math.round(height * scale));
    if (outputWidth > 8192 || outputHeight > 8192 || outputWidth * outputHeight > 32_000_000) tooLarge();
    return { resized, width: outputWidth, height: outputHeight, filters: [
      ...(crop ? [`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`] : []),
      ...(resized ? [`scale=${outputWidth}:${outputHeight}:flags=lanczos`] : []),
    ] };
  }
  private metadata(source: Source, dimensions: { width: number; height: number }, options: Transform,
    frame: ReturnType<Media['frame']>, encoding: 'original' | 'lossless' | 'jpeg', timestamp?: number, pts?: number, quality?: number): MediaFrame {
    const width = options.crop?.width ?? dimensions.width, height = options.crop?.height ?? dimensions.height;
    const detail = options.detail ?? (options.crop ? 'original' : 'auto');
    return { ...frame, source_path: source.path, source_width: dimensions.width, source_height: dimensions.height,
      source_bytes: source.stat.size, original_preserved: true, detail, encoding,
      resized: frame.width !== width || frame.height !== height, scale_x: frame.width / width, scale_y: frame.height / height,
      ...(quality === undefined ? {} : { jpeg_qscale: quality }),
      ...(options.max_width === undefined ? {} : { max_width: options.max_width }), ...(options.crop ? { crop: options.crop } : {}),
      ...(timestamp === undefined ? {} : { requested_timestamp_ms: timestamp }), ...(pts === undefined ? {} : { source_pts_ms: pts }),
      guidance: `Image is ${frame.width}x${frame.height}; source is ${dimensions.width}x${dimensions.height}. Original file is unchanged on the execution node. ` +
        (source.still || source.format === 'gif' ? 'Only the first frame of an animation is shown. ' : '') +
        (encoding === 'jpeg' ? 'This is a high-quality JPEG viewing copy. ' : '') +
        (frame.width !== width || frame.height !== height ? 'This is a resized overview, not pixel-level evidence. ' : '') +
        'For a full-resolution image, read this path alone with detail:"original". For small text or details call the same tool with crop in ORIGINAL source pixel coordinates and detail:"original"; omit max_width to retain crop pixels.' };
  }
  private outputLimit(source: Source, budget: number): never {
    fail('OUTPUT_LIMIT', `Image ${source.path} cannot fit the ${budget}-byte remaining transport budget at the requested detail. ` +
      'Original file is unchanged. Use a smaller crop in original source coordinates, request fewer images/timestamps, or use detail:"auto" for an overview.');
  }
  private imageBudget(frames: MediaFrame[], count: number, options: Transform) {
    const remaining = MAX_MEDIA_TOTAL_BYTES - frames.reduce((sum, frame) => sum + frame.bytes, 0);
    const auto = (options.detail ?? (options.crop ? 'original' : 'auto')) === 'auto';
    return Math.max(0, Math.min(MAX_MEDIA_IMAGE_BYTES, auto ? Math.floor(remaining / (count - frames.length)) : remaining));
  }
  private async opaque(source: Source, dimensions: { width: number; height: number }, options: Transform, timestamp?: number) {
    const target = this.transform(dimensions, options);
    const result = await this.run('ffmpeg', [...base, '-loglevel', 'error',
      ...(timestamp === undefined ? [] : ['-ss', (timestamp / 1000).toFixed(3)]), ...this.input(source),
      '-map', '0:v:0', '-an', '-sn', '-dn', '-frames:v', '1', '-threads', '1',
      '-vf', [...this.canvas(source), ...target.filters, 'format=rgba', 'alphaextract'].join(','),
      '-pix_fmt', 'gray', '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1'], target.width * target.height, source.still?.bytes);
    await this.verify(source);
    return result.stdout.length === target.width * target.height && result.stdout.every(value => value === 255);
  }
  private async decode(source: Source, dimensions: { width: number; height: number; alpha?: boolean }, options: Transform,
    timestamp?: number, budget = MAX_MEDIA_IMAGE_BYTES, pngOnly = false): Promise<MediaFrame> {
    if (budget < 128) this.outputLimit(source, budget);
    const auto = (options.detail ?? (options.crop ? 'original' : 'auto')) === 'auto';
    let opaque = dimensions.alpha ? undefined : true;
    // Try lossless first. Byte-heavy illustrations/photos can keep their pixel
    // dimensions with a high-quality JPEG; transparency stays in PNG throughout.
    const attempts: Array<{ reduction: number; jpeg?: number }> = [{ reduction: 1 }];
    if (auto) {
      if (!pngOnly) attempts.push({ reduction: 1, jpeg: 2 }, { reduction: 1, jpeg: 4 });
      for (const reduction of [0.8, 0.6, 0.4]) {
        attempts.push({ reduction, ...(!pngOnly ? { jpeg: 2 } : {}) });
        // Actual transparency must remain lossless, so retain a PNG fallback.
        if (!pngOnly && dimensions.alpha) attempts.push({ reduction });
      }
    }
    for (const attempt of attempts) {
      await this.verify(source);
      if (attempt.jpeg) {
        opaque ??= await this.opaque(source, dimensions, options, timestamp);
        if (!opaque) continue;
      }
      const { filters } = this.transform(dimensions, options, attempt.reduction);
      let result: { stdout: Buffer; stderr: string };
      try {
        result = await this.run('ffmpeg', [...base, '-loglevel', timestamp === undefined ? 'error' : 'info',
          ...(timestamp === undefined ? [] : ['-ss', (timestamp / 1000).toFixed(3), '-copyts']), ...this.input(source),
          '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-frames:v', '1', '-threads', '1',
          '-vf', [...this.canvas(source), ...filters, ...(timestamp === undefined ? [] : ['showinfo'])].join(',') || 'null',
          ...(attempt.jpeg ? ['-c:v', 'mjpeg', '-q:v', String(attempt.jpeg), '-pix_fmt', 'yuvj444p']
            : ['-c:v', 'png', '-compression_level', '9']), '-f', 'image2pipe', 'pipe:1'], budget, source.still?.bytes);
      } catch (error) {
        if (error instanceof CrossnodeError && error.code === 'OUTPUT_LIMIT') continue;
        throw error;
      }
      if (!result.stdout.length) fail('MEDIA_FRAME_UNAVAILABLE', 'No image was available at the requested timestamp.');
      await this.verify(source);
      const pts = /\bpts_time:([+-]?(?:\d+(?:\.\d*)?|\.\d+))/.exec(result.stderr);
      return this.metadata(source, dimensions, options, this.frame(result.stdout, attempt.jpeg ? 'image/jpeg' : 'image/png'),
        attempt.jpeg ? 'jpeg' : 'lossless', timestamp, timestamp !== undefined && pts ? Math.round(Number(pts[1]) * 1000) : undefined, attempt.jpeg);
    }
    return this.outputLimit(source, budget);
  }
  images(input: unknown, beforeStart?: () => void, filesOverride?: Files) {
    const args = toolSchemas.images_read.parse(input);
    return this.guarded(async () => {
      beforeStart?.();
      const frames: MediaFrame[] = [];
      for (const path of args.paths) {
        const source = await this.source(path, false, filesOverride);
        try {
          const budget = this.imageBudget(frames, args.paths.length, args);
          let dimensions: Awaited<ReturnType<Media['dimensions']>> | undefined;
          if (['png_pipe', 'jpeg_pipe'].includes(source.format) && !args.crop && source.stat.size <= budget) {
            if (source.format === 'png_pipe') {
              const head = Buffer.alloc(24); await source.handle.read(head, 0, head.length, 0);
              const width = head.readUInt32BE(16), height = head.readUInt32BE(20);
              if (!width || !height || width > 16384 || height > 16384 || width * height > 64_000_000)
                fail('OUTPUT_LIMIT', 'Source dimensions exceed the supported media decoder bound.');
              if (!this.transform({ width, height }, args).resized) {
                const frame = this.frame(await this.originalBytes(source), 'image/png');
                frames.push(this.metadata(source, frame, args, frame, 'original'));
                continue;
              }
            } else {
              dimensions = await this.dimensions(source);
              if (!this.transform(dimensions, args).resized) {
                const bytes = await this.originalBytes(source);
                frames.push(this.metadata(source, dimensions, args, this.frame(bytes, 'image/jpeg'), 'original'));
                continue;
              }
            }
          }
          frames.push(await this.decode(source, dimensions ?? await this.dimensions(source), args, undefined, budget));
        } catch (error) {
          if (error instanceof CrossnodeError && !error.message.includes(source.path))
            throw new CrossnodeError(error.code, `Image ${source.path}: ${error.message}`);
          throw error;
        } finally { await source.handle.close(); }
      }
      return { frames };
    });
  }
  /** Owner UI only: a bounded thumbnail of the current file, not historical model evidence. */
  thumbnail(input: string, crop?: Crop) {
    const args = toolSchemas.images_read.parse({ paths: [input], ...(crop ? { crop } : {}) });
    return this.guarded(async () => {
      const source = await this.source(args.paths[0], false);
      try {
        const dimensions = await this.dimensions(source);
        return await this.decode(source, dimensions, { detail: 'auto', max_width: 360, max_height: 240, ...(args.crop ? { crop: args.crop } : {}) }, undefined, MAX_IMAGE_BYTES, true);
      } catch (error) {
        if (error instanceof CrossnodeError && !error.message.includes(source.path))
          throw new CrossnodeError(error.code, `Image ${source.path}: ${error.message}`);
        throw error;
      } finally { await source.handle.close(); }
    });
  }
  /** Owner viewer bytes: keep original resolution, separately from model transport budgets. */
  fullImage(input: string, crop?: Crop) {
    const args = toolSchemas.images_read.parse({ paths: [input], ...(crop ? { crop } : {}) });
    return this.guarded(async () => {
      const source = await this.source(args.paths[0], false);
      try {
        const dimensions = await this.dimensions(source);
        await this.verify(source);
        if (!args.crop) {
          const bytes = Buffer.alloc(source.stat.size);
          let count = 0;
          while (count < bytes.length) {
            this.check();
            const read = await source.handle.read(bytes, count, bytes.length - count, count);
            if (!read.bytesRead) break;
            count += read.bytesRead;
          }
          if (count !== bytes.length) fail('VERSION_CONFLICT', 'Image size changed while reading.');
          await this.verify(source);
          return { bytes, mime_type: IMAGE_MIME[source.format]!, width: dimensions.width, height: dimensions.height };
        }
        const selected = args.crop;
        if (selected.x + selected.width > dimensions.width || selected.y + selected.height > dimensions.height)
          fail('INVALID_REQUEST', 'Crop lies outside the source image dimensions.');
        const result = await this.run('ffmpeg', [...base, '-loglevel', 'error', ...this.input(source),
          '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-frames:v', '1', '-threads', '1',
          '-vf', [...this.canvas(source), `crop=${selected.width}:${selected.height}:${selected.x}:${selected.y}:exact=1`].join(','),
          '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], 16 * 1024 * 1024, source.still?.bytes);
        await this.verify(source);
        const bytes = result.stdout;
        if (bytes.length < 24 || !bytes.subarray(0, 8).equals(png) ||
            bytes.readUInt32BE(16) !== selected.width || bytes.readUInt32BE(20) !== selected.height)
          fail('MEDIA_DECODE_FAILED', 'The full-resolution crop was not produced.');
        return { bytes, mime_type: 'image/png', width: selected.width, height: selected.height };
      } finally { await source.handle.close(); }
    });
  }
  video(input: unknown, beforeStart?: () => void, filesOverride?: Files) {
    const args = toolSchemas.video_frames.parse(input);
    return this.guarded(async () => {
      beforeStart?.();
      const source = await this.source(args.path, true, filesOverride);
      try {
        const dimensions = await this.dimensions(source), frames: MediaFrame[] = [];
        for (const timestamp of args.timestamps_ms) {
          if (dimensions.duration_ms !== undefined && timestamp >= dimensions.duration_ms)
            fail('MEDIA_FRAME_UNAVAILABLE', 'Requested timestamp is outside the video duration.');
          const budget = this.imageBudget(frames, args.timestamps_ms.length, args);
          frames.push(await this.decode(source, dimensions, args, timestamp, budget));
        }
        return { frames };
      } catch (error) {
        if (error instanceof CrossnodeError && !error.message.includes(source.path))
          throw new CrossnodeError(error.code, `Video ${source.path}: ${error.message}`);
        throw error;
      } finally { await source.handle.close(); }
    });
  }
  async close() {
    this.closed = true;
    for (const waiter of this.waiting.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new CrossnodeError('CANCELLED', 'Media decoder is closed.'));
    }
    for (const child of this.children.keys()) child.kill();
    await Promise.allSettled([...this.children.values()]);
  }
}
