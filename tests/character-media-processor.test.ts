import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import {
  animationMediaMime,
  createAnimationMediaProcessor,
  findAnimationMediaTools,
} from '../packages/coordinator/src/character-media-processor.ts';
import type { AnimationMediaMime } from '../packages/coordinator/src/character-media-processor.ts';

const run = promisify(execFile);
function chunk(kind: string, bytes: Buffer) {
  const body = Buffer.concat([Buffer.from(kind), bytes]),
    length = Buffer.alloc(4),
    checksum = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}
function transparentFrame(green: boolean) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8);
  ihdr.writeUInt32BE(8, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const scanlines = Buffer.alloc(8 * 33);
  for (let y = 2; y < 6; y++)
    for (let x = green ? 3 : 2; x < (green ? 7 : 6); x++) {
      const offset = y * 33 + 1 + x * 4;
      scanlines[offset + (green ? 1 : 0)] = 255;
      scanlines[offset + 3] = 255;
    }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test(
  'installed ffmpeg really normalizes PNG, JPEG, GIF, MP4, WebM and animated WebP with alpha posters',
  { timeout: 90_000 },
  async (t) => {
    const signal = AbortSignal.timeout(80_000);
    let tools: Awaited<ReturnType<typeof findAnimationMediaTools>>;
    try {
      tools = await findAnimationMediaTools(signal);
    } catch (error) {
      if ((error as { code?: string }).code === 'MEDIA_PROCESSOR_UNAVAILABLE') {
        t.skip('Local ffmpeg/ffprobe are not installed; no dependencies are downloaded.');
        return;
      }
      throw error;
    }
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-media-real-'));
    t.after(async () => {
      await fs.rm(directory, { recursive: true, force: true });
    });
    const png = transparentFrame(false);
    await fs.writeFile(path.join(directory, 'frame-00.png'), png);
    await fs.writeFile(path.join(directory, 'frame-01.png'), transparentFrame(true));
    const encode = async (filename: string, output: string[]) => {
      await run(
        tools.ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-y',
          '-framerate',
          '5',
          '-i',
          path.join(directory, 'frame-%02d.png'),
          ...output,
          path.join(directory, filename),
        ],
        { windowsHide: true, signal, timeout: 10_000 },
      );
    };
    await encode('source.jpg', ['-frames:v', '1']);
    await encode('source.gif', ['-loop', '0']);
    await encode('source.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
    await encode('source.webm', [
      '-c:v',
      'libvpx-vp9',
      '-pix_fmt',
      'yuva420p',
      '-b:v',
      '0',
      '-lossless',
      '1',
      '-auto-alt-ref',
      '0',
    ]);
    await encode('source.webp', [
      '-c:v',
      'libwebp_anim',
      '-pix_fmt',
      'bgra',
      '-lossless',
      '1',
      '-loop',
      '0',
    ]);
    const processor = createAnimationMediaProcessor(tools);
    const formats: [string, AnimationMediaMime, boolean][] = [
      ['frame-00.png', 'image/png', false],
      ['source.jpg', 'image/jpeg', false],
      ['source.gif', 'image/gif', true],
      ['source.mp4', 'video/mp4', true],
      ['source.webm', 'video/webm', true],
      ['source.webp', 'image/webp', true],
    ];
    for (const [filename, mime, animated] of formats)
      await t.test(mime, async () => {
        const bytes = await fs.readFile(path.join(directory, filename));
        assert.equal(animationMediaMime(bytes), mime);
        const stage = path.join(directory, filename + '-stage');
        await fs.mkdir(stage);
        const phases: string[] = [];
        const result = await processor({
          bytes,
          mime_type: mime,
          stagingDirectory: stage,
          signal,
          onPhase: (phase) => phases.push(phase),
        });
        assert.equal(result.animated, animated);
        assert.equal(result.width, 8);
        assert.equal(result.height, 8);
        assert.equal(result.mime_type, animated ? 'video/webm' : 'image/png');
        assert.equal(animationMediaMime(result.poster), 'image/png');
        assert.equal(animationMediaMime(result.compact), animated ? 'video/webm' : 'image/png');
        assert.ok(phases.includes('decoding') && phases.includes('compact'));
        if (animated)
          assert.ok(
            result.duration_ms! >= 300 && result.duration_ms! <= 550,
            `Unexpected duration ${result.duration_ms}`,
          );
        if (mime === 'image/webp' || mime === 'video/webm' || mime === 'image/png') {
          const decoded = await run(
            tools.ffmpeg,
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-nostdin',
              '-i',
              path.join(stage, 'poster.png'),
              '-frames:v',
              '1',
              '-pix_fmt',
              'rgba',
              '-f',
              'rawvideo',
              'pipe:1',
            ],
            { windowsHide: true, signal, encoding: 'buffer' },
          );
          assert.equal(
            decoded.stdout[3],
            0,
            'Transparent background must survive normalization and poster generation.',
          );
          assert.equal(decoded.stdout[(3 * 8 + 3) * 4 + 3], 255);
        }
        if (mime === 'image/webp') {
          const second = await run(
            tools.ffmpeg,
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-nostdin',
              '-i',
              path.join(stage, 'frame-0001.png'),
              '-frames:v',
              '1',
              '-pix_fmt',
              'rgba',
              '-f',
              'rawvideo',
              'pipe:1',
            ],
            { windowsHide: true, signal, encoding: 'buffer' },
          );
          assert.equal(
            second.stdout[(3 * 8 + 2) * 4 + 3],
            0,
            'Previous frame must be disposed without an opaque trail.',
          );
          assert.equal(second.stdout[(3 * 8 + 6) * 4 + 3], 255);
          assert.equal(second.stdout[(3 * 8 + 6) * 4 + 1], 255);
        }
      });
    await t.test(
      'malformed payload and excessive WebP duration do not produce success',
      async () => {
        const stage = path.join(directory, 'bad-stage');
        await fs.mkdir(stage);
        await assert.rejects(
          processor({
            bytes: png.subarray(0, 24),
            mime_type: 'image/png',
            stagingDirectory: stage,
            signal,
            onPhase: () => {},
          }),
          { code: 'MEDIA_DECODE_FAILED' },
        );
        const webp = await fs.readFile(path.join(directory, 'source.webp'));
        for (let at = 12; at + 8 < webp.length;) {
          const length = webp.readUInt32LE(at + 4);
          if (webp.toString('ascii', at, at + 4) === 'ANMF') {
            webp.writeUIntLE(120001, at + 8 + 12, 3);
            break;
          }
          at += 8 + length + (length & 1);
        }
        await assert.rejects(
          processor({
            bytes: webp,
            mime_type: 'image/webp',
            stagingDirectory: stage,
            signal,
            onPhase: () => {},
          }),
          { code: 'MEDIA_DURATION_LIMIT' },
        );
      },
    );
  },
);
