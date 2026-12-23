import type { FileHandle } from 'node:fs/promises';
import { fail } from '../../contracts/src/index.ts';

/** The first frame of an animated WebP as a still WebP, and where it sits on the canvas. */
export type WebpFirstFrame = {
  bytes: Buffer;
  /** Canvas size: what viewers show, and the coordinates a crop refers to. */
  width: number; height: number;
  frame: { x: number; y: number; width: number; height: number };
};

const u24 = (bytes: Buffer, at: number) => bytes.readUIntLE(at, 3);
const chunk = (type: string, payload: Buffer) => {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1'); head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([head, payload, Buffer.alloc(payload.length & 1)]);
};
const damaged = (): never => fail('MEDIA_DECODE_FAILED', 'This animated WebP is damaged; no first frame could be read.');

/**
 * FFmpeg only learned to open animated WebP recently and reports a 0x0 image before that, so the
 * first frame is unwrapped here: a frame holds the same bitstream chunks as a still file.
 * Undefined when the file is not animated.
 */
export async function webpFirstFrame(handle: FileHandle, size: number): Promise<WebpFirstFrame | undefined> {
  const read = async (at: number, length: number) => {
    const bytes = Buffer.alloc(length);
    for (let count = 0; count < length;) {
      const { bytesRead } = await handle.read(bytes, count, length - count, at + count);
      if (!bytesRead) damaged();
      count += bytesRead;
    }
    return bytes;
  };
  if (size < 30) return;
  const head = await read(0, 30);
  if (head.toString('latin1', 12, 16) !== 'VP8X' || !(head[20] & 0x02)) return;
  const width = u24(head, 24) + 1, height = u24(head, 27) + 1;
  if (width > 16384 || height > 16384 || width * height > 64_000_000)
    fail('OUTPUT_LIMIT', 'Source dimensions exceed the supported media decoder bound.');
  // Colour profile and animation parameters come first; anything longer is not a real file.
  for (let at = 12, seen = 0; at + 8 <= size && seen < 64; seen++) {
    const header = await read(at, 8), type = header.toString('latin1', 0, 4), length = header.readUInt32LE(4);
    if (at + 8 + length > size) damaged();
    if (type !== 'ANMF') { at += 8 + length + (length & 1); continue; }
    if (length < 24) damaged();
    const body = await read(at + 8, length);
    const frame = { x: u24(body, 0) * 2, y: u24(body, 3) * 2, width: u24(body, 6) + 1, height: u24(body, 9) + 1 };
    if (frame.x + frame.width > width || frame.y + frame.height > height) damaged();
    let alpha: Buffer | undefined;
    for (let sub = 16; sub + 8 <= body.length;) {
      const kind = body.toString('latin1', sub, sub + 4), bytes = body.readUInt32LE(sub + 4);
      if (sub + 8 + bytes > body.length) damaged();
      const payload = body.subarray(sub + 8, sub + 8 + bytes);
      if (kind === 'ALPH') alpha = payload;
      if (kind === 'VP8 ' || kind === 'VP8L') {
        const chunks = [chunk(kind, payload)];
        if (alpha && kind === 'VP8 ') {
          const extended = Buffer.alloc(10);
          extended[0] = 0x10;
          extended.writeUIntLE(frame.width - 1, 4, 3); extended.writeUIntLE(frame.height - 1, 7, 3);
          chunks.unshift(chunk('VP8X', extended), chunk('ALPH', alpha));
        }
        return { bytes: chunk('RIFF', Buffer.concat([Buffer.from('WEBP'), ...chunks])), width, height, frame };
      }
      sub += 8 + bytes + (bytes & 1);
    }
    damaged();
  }
  return damaged();
}
