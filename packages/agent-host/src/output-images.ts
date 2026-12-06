import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import type {NativeAgentSource} from '../../contracts/src/native-subagents.ts';
import {
  MAX_OUTPUT_IMAGE_BYTES,
  MAX_OUTPUT_IMAGE_TOTAL_BYTES,
  MAX_OUTPUT_IMAGES,
  outputImageType,
  type OutputImageEvent,
} from '../../contracts/src/output-image.ts';

// Native JSON can repeat image bodies in an item, its final turn, and a snapshot.
// These transport limits are separate from the much smaller sanitized text budget.
export const MAX_NATIVE_IMAGE_LINE_BYTES =
  Math.ceil(MAX_OUTPUT_IMAGE_TOTAL_BYTES / 3) * 4 + 8 * 1024 * 1024;
export const MAX_NATIVE_IMAGE_TRANSPORT_BYTES = MAX_NATIVE_IMAGE_LINE_BYTES * 3 + 64 * 1024 * 1024;
const MAX_ENCODED_IMAGE_BYTES = Math.ceil(MAX_OUTPUT_IMAGE_BYTES / 3) * 4;
const extensions = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
} as const;
type Provider = 'codex' | 'claude' | 'dsh';
type ImageState = { id: string; queued: boolean; settled: boolean; agent_source?: NativeAgentSource; native_turn_id?: string };
type ImageInput = { result?: unknown; savedPath?: unknown; fileId?: unknown };
type Event = Record<string, any>;

/** Large-frame allowance requires native envelope and image discriminators before its body. */
export function nativeImageLineLimit(
  line: string,
  provider: Provider,
  ordinaryLimit: number,
): number {
  const prefix = line.slice(0, ordinaryLimit);
  if (provider === 'claude') {
    // Claude can repeat an MCP image in message.tool_result and tool_use_result.
    // Recognize the real JSON nesting before its large base64 body; text quoting
    // image-like JSON or an unrelated object must keep the ordinary line limit.
    type Role = 'root' | 'message' | 'messageContent' | 'toolResult' | 'toolContent' | 'image' | 'source' | 'other';
    type Frame = { array: boolean; role: Role; key?: string; expectsKey: boolean; type?: string; mime?: string; tool?: Frame; image?: Frame };
    const stack: Frame[] = [];
    let root: Frame | undefined;
    let foundImage = false;
    const media = (value?: string) => ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(value ?? '');
    for (let cursor = 0; cursor < prefix.length && !foundImage;) {
      const char = prefix[cursor];
      const parent = stack.at(-1);
      if (char === '{' || char === '[') {
        const array = char === '[';
        let role: Role = 'other';
        if (!parent && !root && !array) role = 'root';
        else if (!array && parent?.role === 'root' && parent.key === 'message') role = 'message';
        else if (array && parent?.role === 'message' && parent.key === 'content') role = 'messageContent';
        else if (!array && parent?.array && parent.role === 'messageContent') role = 'toolResult';
        else if (array && parent?.role === 'toolResult' && parent.key === 'content') role = 'toolContent';
        else if (!array && parent?.array && parent.role === 'toolContent') role = 'image';
        else if (!array && parent?.role === 'image' && parent.key === 'source') role = 'source';
        const frame: Frame = { array, role, expectsKey: !array,
          ...(role === 'toolContent' ? { tool: parent } : role === 'image' ? { tool: parent?.tool }
            : role === 'source' ? { tool: parent?.tool, image: parent } : {}) };
        if (role === 'root') root = frame;
        stack.push(frame); cursor++; continue;
      }
      if (char === '}' || char === ']') { stack.pop(); cursor++; continue; }
      if (char === ',') {
        if (parent && !parent.array) { parent.expectsKey = true; parent.key = undefined; }
        cursor++; continue;
      }
      if (char !== '"') { cursor++; continue; }
      if (parent && !parent.array && !parent.expectsKey && parent.key === 'data'
        && root?.type === 'user' && parent.tool?.type === 'tool_result') {
        const image = parent.role === 'source' ? parent.image : parent.role === 'image' ? parent : undefined;
        const validSource = parent.role === 'source' ? parent.type === 'base64' && media(parent.mime) : media(parent.mime);
        if (image?.type === 'image' && validSource && /[A-Za-z0-9+/]/.test(prefix[cursor + 1] ?? '')) {
          foundImage = true; break;
        }
      }
      const start = cursor++;
      let closed = false;
      while (cursor < prefix.length) {
        if (prefix[cursor] === '\\') { cursor += 2; continue; }
        if (prefix[cursor++] === '"') { closed = true; break; }
      }
      if (!closed) break;
      // Only small field names and discriminators are needed. Never copy a
      // multi-MiB image or text string merely to classify a transport frame.
      if (!parent || parent.array || cursor - start > 256) continue;
      let value: string;
      try { value = JSON.parse(prefix.slice(start, cursor)); } catch { continue; }
      if (parent.expectsKey) { parent.key = value; parent.expectsKey = false; }
      else if (parent.key === 'type') parent.type = value;
      else if (parent.key === 'media_type' || parent.key === 'mimeType') parent.mime = value;
    }
    if (root?.type === 'user') return foundImage ? Math.max(ordinaryLimit, 16 * 1024 * 1024) : ordinaryLimit;
  }
  const image =
    provider === 'codex'
      ? /"method"\s*:\s*"(?:item\/(?:started|completed)|turn\/completed)"/.test(prefix) &&
        /"type"\s*:\s*"imageGeneration"/.test(prefix)
      : provider === 'claude'
        ? /"type"\s*:\s*"assistant"/.test(prefix) && /"type"\s*:\s*"image"/.test(prefix)
        : /"method"\s*:\s*"session\.event"/.test(prefix) &&
          /"type"\s*:\s*"assistant\/message"/.test(prefix) &&
          /"type"\s*:\s*"image"/.test(prefix);
  return image ? MAX_NATIVE_IMAGE_LINE_BYTES : ordinaryLimit;
}

function record(value: unknown): value is Event {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function imageError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
function inside(root: string, filename: string) {
  const relative = path.relative(root, filename);
  return (
    relative !== '' &&
    !relative.startsWith('..' + path.sep) &&
    relative !== '..' &&
    !path.isAbsolute(relative)
  );
}
function decodeImage(value: unknown) {
  if (typeof value !== 'string' || !value.trim())
    throw imageError('OUTPUT_IMAGE_UNAVAILABLE', 'The native image has no local bytes.');
  if (value.length > MAX_ENCODED_IMAGE_BYTES + 1024)
    throw imageError('OUTPUT_IMAGE_LIMIT', 'The generated image exceeds 20 MiB.');
  let encoded = value.trim();
  if (encoded.startsWith('data:')) {
    const match = /^data:image\/(?:png|jpeg|webp|gif);base64,([\s\S]+)$/i.exec(encoded);
    if (!match)
      throw imageError('OUTPUT_IMAGE_INVALID', 'The native image encoding is unsupported.');
    encoded = match[1];
  }
  encoded = encoded.replace(/[\r\n]/g, '');
  if (encoded.length > MAX_ENCODED_IMAGE_BYTES)
    throw imageError('OUTPUT_IMAGE_LIMIT', 'The generated image exceeds 20 MiB.');
  if (
    !encoded ||
    encoded.length % 4 === 1 ||
    /[^a-zA-Z0-9+/=]/.test(encoded) ||
    !/^[a-zA-Z0-9+/]*={0,2}$/.test(encoded)
  )
    throw imageError('OUTPUT_IMAGE_INVALID', 'The native image is not valid base64.');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_OUTPUT_IMAGE_BYTES)
    throw imageError('OUTPUT_IMAGE_LIMIT', 'The generated image exceeds 20 MiB.');
  if (bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, ''))
    throw imageError('OUTPUT_IMAGE_INVALID', 'The native image base64 is incomplete.');
  return bytes;
}

function imageDimensions(bytes: Buffer, mime: NonNullable<ReturnType<typeof outputImageType>>) {
  let width = 0,
    height = 0;
  if (mime === 'image/png') {
    if (
      bytes.length < 57 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(8) !== 13
    )
      throw imageError('OUTPUT_IMAGE_INVALID', 'The generated PNG header is invalid.');
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
    let offset = 8,
      hasData = false,
      complete = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset),
        end = offset + length + 12;
      if (end > bytes.length) break;
      const kind = bytes.toString('ascii', offset + 4, offset + 8);
      if (kind === 'IDAT') hasData = true;
      if (kind === 'IEND') {
        complete = length === 0 && hasData && end === bytes.length;
        break;
      }
      offset = end;
    }
    if (!complete) throw imageError('OUTPUT_IMAGE_INVALID', 'The generated PNG is incomplete.');
  } else if (mime === 'image/gif') {
    width = bytes.readUInt16LE(6);
    height = bytes.readUInt16LE(8);
    if (bytes.at(-1) !== 0x3b)
      throw imageError('OUTPUT_IMAGE_INVALID', 'The generated GIF is incomplete.');
  } else if (mime === 'image/webp') {
    if (bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.length < 25)
      throw imageError('OUTPUT_IMAGE_INVALID', 'The generated WebP is incomplete.');
    const kind = bytes.toString('ascii', 12, 16);
    if (kind === 'VP8X' && bytes.length >= 30) {
      width = bytes.readUIntLE(24, 3) + 1;
      height = bytes.readUIntLE(27, 3) + 1;
    } else if (kind === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (
      kind === 'VP8 ' &&
      bytes.length >= 30 &&
      bytes.subarray(23, 26).equals(Buffer.from([0x9d, 1, 0x2a]))
    ) {
      width = bytes.readUInt16LE(26) & 0x3fff;
      height = bytes.readUInt16LE(28) & 0x3fff;
    }
  } else {
    if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9)
      throw imageError('OUTPUT_IMAGE_INVALID', 'The generated JPEG is incomplete.');
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 0xff) break;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        ) &&
        length >= 8
      ) {
        height = bytes.readUInt16BE(offset + 3);
        width = bytes.readUInt16BE(offset + 5);
        break;
      }
      offset += length;
    }
  }
  if (!width || !height || width > 16384 || height > 16384 || width * height > 32_000_000)
    throw imageError(
      'OUTPUT_IMAGE_DIMENSIONS',
      'The generated image has invalid dimensions or exceeds 32 million pixels.',
    );
  return { width, height };
}

/** One turn's native output only. Never interprets Markdown or user/tool-input images. */
export class OutputImageCollector {
  private readonly options: {
    cwd: string;
    /** Coordinator-owned runtime directory where sidecar files are staged for SessionImageOutputs. */
    sidecarDir?: string;
    codexHome?: string;
    /** Additional native directories whose saved images may be read (e.g. agy's brain directory). */
    outputRoots?: string[];
    emit: (event: Event) => void;
    signal?: AbortSignal;
    flushTimeoutMs?: number;
  };
  private readonly images = new Map<string, ImageState>();
  private tail: Promise<void> = Promise.resolve();
  private totalBytes = 0;
  private sequence = 0;
  private accepting = true;
  private finished = false;
  private limitReported = false;
  private finishing?: Promise<void>;
  private readonly controller = new AbortController();
  private readonly abort = () => this.cancel();

  constructor(options: OutputImageCollector['options']) {
    this.options = options;
    options.signal?.addEventListener('abort', this.abort, { once: true });
    if (options.signal?.aborted) this.cancel();
  }

  observe(provider: Provider, event: Event, agentSource?: NativeAgentSource): void {
    if (!this.accepting || this.controller.signal.aborted) return;
    if (provider === 'codex') {
      // The adapter supplies this only after checking native ancestry and turn
      // ownership. Keep the source bound to that exact incoming child thread.
      if (agentSource && event.params?.threadId !== agentSource.native_id) return;
      if (
        ['item/started', 'item/completed'].includes(event.method) &&
        event.params?.item?.type === 'imageGeneration'
      )
        this.codexItem(event.params.item, event.method === 'item/completed', agentSource, event.params?.turnId);
      else if (event.method === 'turn/completed') {
        const items = event.params?.turn?.items;
        if (Array.isArray(items)) for (const item of items)
          if (item?.type === 'imageGeneration') this.codexItem(item, true, agentSource, event.params?.turn?.id);
        if (agentSource) {
          const status = event.params?.turn?.status;
          // Already completed native images may still be writing their
          // sidecars. Only unfinished generation belongs to this child stop.
          for (const state of this.images.values())
            if (state.agent_source?.native_id === agentSource.native_id && state.native_turn_id === event.params?.turn?.id && !state.queued)
              this.settle(state, {status: status === 'interrupted' ? 'cancelled' : status === 'failed' ? 'failed' : 'unavailable',
                error: {code: 'OUTPUT_IMAGE_UNAVAILABLE', message: 'The subagent turn ended before this image was available.'}});
        }
      }
      return;
    }
    const native =
      provider === 'claude' && event.type === 'assistant'
        ? event.message
        : provider === 'dsh' &&
            event.method === 'session.event' &&
            event.params?.event?.type === 'assistant/message' &&
            event.params.event.data?.interrupted !== true
          ? event.params.event.data?.message
          : undefined;
    if (
      !record(native) ||
      (native.role != null && native.role !== 'assistant') ||
      !Array.isArray(native.content)
    )
      return;
    const messageId =
      native.id ?? event.uuid ?? event.params?.event?.seq ?? `message-${++this.sequence}`;
    native.content.forEach((block: unknown, index: number) => {
      if (!record(block) || block.type !== 'image') return;
      const data =
        record(block.source) && block.source.type === 'base64' ? block.source.data : block.data;
      // URL-only blocks remain explicit unavailable outputs; never download an arbitrary URL.
      this.enqueue(`${provider}:${String(messageId)}:${index}`, { result: data });
    });
  }

  /** Shows a generating placeholder for native work whose file is not available yet. */
  observePending(nativeId: string): void {
    if (!this.accepting || this.controller.signal.aborted) return;
    this.begin(nativeId);
  }

  /** A native image file the adapter has already attributed to this turn's output. */
  observeSavedImage(nativeId: string, savedPath: string): void {
    if (!this.accepting || this.controller.signal.aborted) return;
    this.enqueue(nativeId, { savedPath });
  }

  private codexItem(item: Event, completed: boolean, agentSource?: NativeAgentSource, nativeTurnId?: string) {
    if (typeof item.id !== 'string' || !item.id) return;
    const id = agentSource
      ? 'codex-child:' + createHash('sha256').update(JSON.stringify([agentSource.native_id, nativeTurnId, item.id])).digest('hex')
      : `codex:${item.id}`;
    const state = this.begin(id, agentSource, nativeTurnId);
    if (!state || !completed || state.settled || state.queued) return;
    if (item.failure || ['failed', 'cancelled', 'canceled', 'interrupted'].includes(item.status)) {
      this.settle(state, {
        status: ['cancelled', 'canceled', 'interrupted'].includes(item.status)
          ? 'cancelled'
          : 'failed',
        error: {
          code:
            item.failure?.type === 'usageLimitExceeded'
              ? 'IMAGE_USAGE_LIMIT_EXCEEDED'
              : 'OUTPUT_IMAGE_FAILED',
          message: 'Native image generation did not complete.',
        },
      });
      return;
    }
    this.enqueue(id, { result: item.result, savedPath: item.savedPath, fileId: item.fileId });
  }

  private begin(nativeId: string, agentSource?: NativeAgentSource, nativeTurnId?: string): ImageState | undefined {
    const id =
      nativeId.length <= 512
        ? nativeId
        : 'image:' + createHash('sha256').update(nativeId).digest('hex');
    const previous = this.images.get(id);
    if (previous) return previous;
    if (this.images.size >= MAX_OUTPUT_IMAGES) {
      if (!this.limitReported) {
        this.limitReported = true;
        this.publish({
          id: 'output-image-limit',
          status: 'unavailable',
          error: {
            code: 'OUTPUT_IMAGE_LIMIT',
            message: 'A turn supports at most 32 output images.',
          },
        });
      }
      return;
    }
    const state: ImageState = { id, queued: false, settled: false,
      ...(agentSource ? {agent_source: structuredClone(agentSource), native_turn_id: nativeTurnId} : {}) };
    this.images.set(id, state);
    this.publish({ id, status: 'generating', ...(state.agent_source ? {agent_source: state.agent_source} : {}) });
    return state;
  }

  private enqueue(id: string, input: ImageInput) {
    const state = this.begin(id);
    if (!state || state.queued || state.settled) return;
    state.queued = true;
    this.tail = this.tail.then(async () => {
      if (state.settled || this.controller.signal.aborted) return;
      try {
        let bytes: Buffer;
        if (typeof input.savedPath === 'string' && input.savedPath.trim())
          bytes = await this.readSavedImage(input.savedPath);
        else if (typeof input.result === 'string' && input.result.trim())
          bytes = decodeImage(input.result);
        else
          throw imageError(
            'OUTPUT_IMAGE_UNAVAILABLE',
            input.fileId
              ? 'This image is stored by the native service; its file download interface is unavailable.'
              : 'The native image has no local bytes.',
          );
        this.checkActive();
        const mime = outputImageType(bytes);
        if (!mime)
          throw imageError(
            'OUTPUT_IMAGE_INVALID',
            'Only PNG, JPEG, WebP and GIF output images are supported.',
          );
        const dimensions = imageDimensions(bytes, mime);
        if (this.totalBytes + bytes.length > MAX_OUTPUT_IMAGE_TOTAL_BYTES)
          throw imageError('OUTPUT_IMAGE_LIMIT', 'Output images exceed the 100 MiB turn limit.');
        this.totalBytes += bytes.length;
        const root = await fs.realpath(this.options.sidecarDir ?? this.options.cwd);
        this.checkActive();
        const filename = `crossnode-output-${randomBytes(16).toString('hex')}.${extensions[mime]}`;
        const sidecar = path.join(root, filename);
        let created = false;
        try {
          const handle = await fs.open(sidecar, 'wx', 0o600);
          created = true;
          try {
            this.checkActive();
            await handle.writeFile(bytes, { signal: this.controller.signal });
          } finally {
            await handle.close();
          }
          this.checkActive();
          this.settle(state, {
            status: 'completed',
            source: {
              filename,
              mime_type: mime,
              bytes: bytes.length,
              sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
              ...dimensions,
            },
          });
        } catch (error) {
          // Only our exclusive sidecar is removed; native images are always preserved.
          if (created) await fs.unlink(sidecar).catch(() => {});
          throw error;
        }
      } catch (error) {
        if (state.settled) return;
        const known = error as { code?: string; message?: string };
        this.settle(state, {
          status: this.controller.signal.aborted ? 'cancelled' : 'unavailable',
          error: {
            code: known.code?.startsWith('OUTPUT_IMAGE_') ? known.code : 'OUTPUT_IMAGE_UNAVAILABLE',
            message: known.code?.startsWith('OUTPUT_IMAGE_')
              ? String(known.message).slice(0, 500)
              : 'The native output image could not be materialized.',
          },
        });
      }
    });
  }

  private checkActive() {
    this.controller.signal.throwIfAborted();
  }

  private async readSavedImage(filename: string): Promise<Buffer> {
    if (!path.isAbsolute(filename))
      throw imageError('OUTPUT_IMAGE_PATH', 'The native image path is not absolute.');
    const canonical = await fs.realpath(filename);
    const roots = [await fs.realpath(this.options.cwd)];
    if (this.options.sidecarDir && this.options.sidecarDir !== this.options.cwd) {
      const staged = await fs.realpath(this.options.sidecarDir).catch(() => undefined);
      if (staged && !roots.includes(staged)) roots.push(staged);
    }
    if (this.options.codexHome) {
      const generated = await fs
        .realpath(path.join(this.options.codexHome, 'generated_images'))
        .catch(() => undefined);
      if (generated) roots.push(generated);
    }
    for (const root of this.options.outputRoots ?? []) {
      const allowed = await fs.realpath(root).catch(() => undefined);
      if (allowed) roots.push(allowed);
    }
    if (!roots.some((root) => inside(root, canonical)))
      throw imageError(
        'OUTPUT_IMAGE_PATH',
        'The native image is outside the allowed output directories.',
      );
    this.checkActive();
    const before = await fs.stat(canonical);
    if (!before.isFile())
      throw imageError('OUTPUT_IMAGE_PATH', 'The native image is not a regular file.');
    if (before.size > MAX_OUTPUT_IMAGE_BYTES)
      throw imageError('OUTPUT_IMAGE_LIMIT', 'The generated image exceeds 20 MiB.');
    const handle = await fs.open(
      canonical,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino)
        throw imageError(
          'OUTPUT_IMAGE_PATH',
          'The native image changed while it was being opened.',
        );
      // A file that grows during reading cannot allocate unbounded memory.
      const buffer = Buffer.alloc(Math.min(MAX_OUTPUT_IMAGE_BYTES + 1, before.size + 1));
      let offset = 0;
      while (offset < buffer.length) {
        this.checkActive();
        const result = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!result.bytesRead) break;
        offset += result.bytesRead;
      }
      if (offset !== before.size || (await handle.stat()).size !== before.size)
        throw imageError(
          'OUTPUT_IMAGE_INVALID',
          'The native image changed while it was being read.',
        );
      return buffer.subarray(0, offset);
    } finally {
      await handle.close();
    }
  }

  private publish(event: OutputImageEvent) {
    if (!this.finished) this.options.emit({ method: 'crossnode/imageOutput', params: event });
  }
  private settle(state: ImageState, event: Omit<OutputImageEvent, 'id'>) {
    if (state.settled) return;
    state.settled = true;
    this.publish({ id: state.id, ...event, ...(state.agent_source ? {agent_source: state.agent_source} : {}) });
  }
  cancel() {
    this.accepting = false;
    this.controller.abort();
    for (const state of this.images.values()) this.settle(state, { status: 'cancelled' });
  }

  /** Always call before the enclosing runtime publishes its terminal turn/exit. */
  finish(status = 'completed'): Promise<void> {
    if (this.finishing) return this.finishing;
    this.accepting = false;
    this.finishing = (async () => {
      if (['cancelled', 'interrupted', 'aborted'].includes(status)) this.cancel();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const abortWait = new Promise<void>((resolve) => {
        if (this.controller.signal.aborted) resolve();
        else this.controller.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      try {
        await Promise.race([
          this.tail,
          abortWait,
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              for (const state of this.images.values())
                this.settle(state, {
                  status: 'unavailable',
                  error: {
                    code: 'OUTPUT_IMAGE_TIMEOUT',
                    message: 'Materializing the native image timed out.',
                  },
                });
              this.controller.abort();
              resolve();
            }, this.options.flushTimeoutMs ?? 15000);
          }),
        ]);
        for (const state of this.images.values())
          this.settle(state, {
            status: status === 'failed' ? 'failed' : 'unavailable',
            error: {
              code: 'OUTPUT_IMAGE_UNAVAILABLE',
              message: 'The turn ended before this image was available.',
            },
          });
      } finally {
        clearTimeout(timer);
        this.options.signal?.removeEventListener('abort', this.abort);
        this.finished = true;
      }
    })();
    return this.finishing;
  }
}
