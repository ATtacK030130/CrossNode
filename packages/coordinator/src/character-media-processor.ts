import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflate } from 'node:zlib';
import { promisify } from 'node:util';
import { setImmediate as yieldEventLoop } from 'node:timers/promises';
import { fail } from '../../contracts/src/index.ts';

export const MAX_ANIMATION_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_ANIMATION_STORAGE_BYTES = 512 * 1024 * 1024;
export const MAX_ANIMATION_DURATION_MS = 120_000;
export const MAX_ANIMATION_FRAMES = 3600;
const MAX_PIXELS = 4096 * 4096;
const MAX_STAGING_BYTES = 128 * 1024 * 1024;
export type AnimationMediaMime =
  'video/mp4' | 'video/webm' | 'image/gif' | 'image/webp' | 'image/png' | 'image/jpeg';
export interface ProcessedAnimationMedia {
  content: Buffer;
  mime_type: AnimationMediaMime;
  poster: Buffer;
  compact: Buffer;
  compact_mime_type: AnimationMediaMime;
  width: number;
  height: number;
  duration_ms: number | null;
  animated: boolean;
}
export interface AnimationMediaProcessorInput {
  bytes: Buffer;
  mime_type: AnimationMediaMime;
  stagingDirectory: string;
  signal: AbortSignal;
  onPhase: (phase: string) => void;
}
export type AnimationMediaProcessor = (
  input: AnimationMediaProcessorInput,
) => Promise<ProcessedAnimationMedia>;

/** Magic is checked independently of the user-supplied extension and Content-Type. */
export function animationMediaMime(bytes: Buffer): AnimationMediaMime | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (bytes.length >= 13 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (
    bytes.length >= 20 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.length >= 8 && bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex')))
    return 'video/webm';
  return null;
}

type ToolPaths = { ffmpeg: string; ffprobe: string };
type CommandResult = { stdout: Buffer; stderr: Buffer };
function command(
  executable: string,
  args: string[],
  signal: AbortSignal,
  maxBuffer = 1024 * 1024,
  timeout = 60_000,
): Promise<CommandResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    // Never invoke a shell or inherit the caller's stdin. Cancellation terminates the actual process.
    execFile(
      executable,
      args,
      { windowsHide: true, signal, timeout, maxBuffer, encoding: 'buffer' },
      (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      },
    );
  });
}

/** Explicit paths, packaged tools, then PATH. Nothing is installed or downloaded. */
export async function findAnimationMediaTools(
  signal: AbortSignal,
  configured: Partial<ToolPaths> = {},
): Promise<ToolPaths> {
  const result = {} as ToolPaths;
  for (const name of ['ffmpeg', 'ffprobe'] as const) {
    const upper = name.toUpperCase();
    const explicit =
      configured[name] ?? process.env[`CROSSNODE_${upper}_PATH`] ?? process.env[`${upper}_PATH`];
    const suffix = process.platform === 'win32' ? '.exe' : '';
    const packaged = fileURLToPath(
      new URL(`../../../dist/native/media-tools/${name}${suffix}`, import.meta.url),
    );
    const candidates = explicit ? [explicit] : [packaged, name];
    for (const candidate of candidates) {
      try {
        await command(candidate, ['-version'], signal, 256 * 1024, 5000);
        result[name] = candidate;
        break;
      } catch {
        signal.throwIfAborted();
      }
    }
    if (!result[name])
      fail(
        'MEDIA_PROCESSOR_UNAVAILABLE',
        `本机无法使用 ${name}。请安装 ffmpeg，或配置 CROSSNODE_${upper}_PATH 后重试。`,
      );
  }
  return result;
}

interface Probe {
  streams?: {
    codec_type?: string;
    codec_name?: string;
    pix_fmt?: string;
    width?: number;
    height?: number;
    duration?: string;
    nb_frames?: string;
    nb_read_frames?: string;
    tags?: Record<string, string>;
  }[];
  format?: { duration?: string };
}
const basic = ['-hide_banner', '-loglevel', 'error', '-max_alloc', '67108864'];
const inputSafety = [
  '-protocol_whitelist',
  'file,pipe',
  '-probesize',
  '5242880',
  '-analyzeduration',
  '5000000',
];
const outputSafety = ['-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1'];
function dimensions(width: number, height: number) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 4096 ||
    height > 4096 ||
    width * height > MAX_PIXELS
  )
    fail('MEDIA_DIMENSIONS_LIMIT', '媒体宽高必须在 1–4096 像素之间，且像素总量不能超过 1600 万。');
}
async function probe(
  tools: ToolPaths,
  filename: string,
  signal: AbortSignal,
  count = false,
): Promise<Probe> {
  try {
    const result = await command(
      tools.ffprobe,
      [
        ...basic,
        ...inputSafety,
        ...(count ? ['-count_frames'] : []),
        '-show_streams',
        '-show_format',
        '-of',
        'json',
        filename,
      ],
      signal,
      1024 * 1024,
      30_000,
    );
    return JSON.parse(result.stdout.toString('utf8')) as Probe;
  } catch {
    signal.throwIfAborted();
    fail('MEDIA_DECODE_FAILED', '本机媒体处理器无法读取该文件；请检查文件是否完整或换用其他编码。');
  }
}
async function transcode(
  tools: ToolPaths,
  args: string[],
  signal: AbortSignal,
  maxBuffer?: number,
) {
  try {
    return await command(
      tools.ffmpeg,
      [...basic, '-nostdin', '-y', '-filter_threads', '1', '-filter_complex_threads', '1', ...args],
      signal,
      maxBuffer,
    );
  } catch {
    signal.throwIfAborted();
    fail(
      'MEDIA_DECODE_FAILED',
      '媒体解码或转换失败，文件可能损坏、不受本机编码器支持，或超出处理时间限制。',
    );
  }
}
async function readBounded(filename: string, maxBytes = MAX_ANIMATION_MEDIA_BYTES) {
  const st = await fs.stat(filename);
  if (!st.isFile() || st.size < 1 || st.size > maxBytes)
    fail('MEDIA_OUTPUT_LIMIT', '规范化媒体超过单个文件 20 MiB 的限制。');
  return fs.readFile(filename);
}
const scale = (size: number) =>
  `scale=w='max(2,min(${size},iw))':h='max(2,min(${size},ih))':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;

// ffmpeg versions bundled by common Windows installations do not decode ANMF frames.
// Parse the bounded WebP animation container, decode each frame with ffmpeg, and compose
// its explicit blend/disposal operations before encoding the normal browser media.
interface WebpFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  duration: number;
  flags: number;
  chunks: Buffer;
}
function webpAnimation(bytes: Buffer) {
  if (animationMediaMime(bytes) !== 'image/webp') return null;
  if (bytes.readUInt32LE(4) + 8 !== bytes.length)
    fail('MEDIA_DECODE_FAILED', 'WebP 容器长度无效。');
  let width = 0,
    height = 0,
    animated = false,
    background = Buffer.alloc(4);
  const frames: WebpFrame[] = [];
  for (let at = 12; at < bytes.length;) {
    if (at + 8 > bytes.length) fail('MEDIA_DECODE_FAILED', 'WebP 数据不完整。');
    const kind = bytes.toString('ascii', at, at + 4),
      length = bytes.readUInt32LE(at + 4),
      start = at + 8;
    if (start + length + (length & 1) > bytes.length)
      fail('MEDIA_DECODE_FAILED', 'WebP 帧超出容器范围。');
    const data = bytes.subarray(start, start + length);
    if (kind === 'VP8X' && length === 10) {
      animated = !!(data[0] & 2);
      width = data.readUIntLE(4, 3) + 1;
      height = data.readUIntLE(7, 3) + 1;
      dimensions(width, height);
    }
    // ANIM background is a presentation hint (encoders often write opaque white).
    // Browser WebP compositing starts and disposes on transparent pixels; filling
    // that hint here would permanently flatten otherwise transparent characters.
    if (kind === 'ANMF') {
      if (length < 24 || !animated) fail('MEDIA_DECODE_FAILED', 'WebP 动画帧无效。');
      const frame: WebpFrame = {
        x: data.readUIntLE(0, 3) * 2,
        y: data.readUIntLE(3, 3) * 2,
        width: data.readUIntLE(6, 3) + 1,
        height: data.readUIntLE(9, 3) + 1,
        duration: Math.max(10, data.readUIntLE(12, 3)),
        flags: data[15],
        chunks: data.subarray(16),
      };
      if (frame.x + frame.width > width || frame.y + frame.height > height || frame.flags > 3)
        fail('MEDIA_DECODE_FAILED', 'WebP 动画帧超出画布。');
      frames.push(frame);
      if (frames.length > 600 || width * height * frames.length > 160_000_000)
        fail('MEDIA_FRAME_LIMIT', 'WebP 动画超过 600 帧或总解码像素限制，请缩短动画或降低分辨率。');
    }
    at = start + length + (length & 1);
  }
  if (!animated) return null;
  if (!frames.length) fail('MEDIA_DECODE_FAILED', 'WebP 动画没有可播放的帧。');
  const duration = frames.reduce((n, frame) => n + frame.duration, 0);
  if (duration > MAX_ANIMATION_DURATION_MS) fail('MEDIA_DURATION_LIMIT', '动画不能超过 120 秒。');
  return { width, height, frames, duration, background };
}
function pngChunk(kind: string, bytes: Buffer) {
  const name = Buffer.from(kind),
    checksum = Buffer.concat([name, bytes]),
    header = Buffer.alloc(4),
    footer = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length);
  footer.writeUInt32BE(crc32(checksum));
  return Buffer.concat([header, checksum, footer]);
}
const compress = promisify(deflate);
async function rgbaPng(rgba: Buffer, width: number, height: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', await compress(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
async function composeWebp(
  animation: NonNullable<ReturnType<typeof webpAnimation>>,
  tools: ToolPaths,
  input: AnimationMediaProcessorInput,
) {
  const { width, height, frames, background } = animation,
    canvas = Buffer.alloc(width * height * 4),
    manifest = ['ffconcat version 1.0'];
  for (let at = 0; at < canvas.length; at += 4) background.copy(canvas, at);
  let totalBytes = 0;
  for (const [index, frame] of frames.entries()) {
    input.signal.throwIfAborted();
    const vp8x = Buffer.alloc(18);
    vp8x.write('VP8X');
    vp8x.writeUInt32LE(10, 4);
    vp8x[8] = 0x10;
    vp8x.writeUIntLE(frame.width - 1, 12, 3);
    vp8x.writeUIntLE(frame.height - 1, 15, 3);
    const body = Buffer.concat([Buffer.from('WEBP'), vp8x, frame.chunks]),
      riff = Buffer.alloc(8);
    riff.write('RIFF');
    riff.writeUInt32LE(body.length, 4);
    const filename = path.join(input.stagingDirectory, 'webp-frame.webp');
    await fs.writeFile(filename, Buffer.concat([riff, body]));
    const decoded = await transcode(
      tools,
      [
        ...inputSafety,
        '-threads',
        '1',
        '-i',
        filename,
        ...outputSafety,
        '-frames:v',
        '1',
        '-threads',
        '1',
        '-pix_fmt',
        'rgba',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      input.signal,
      frame.width * frame.height * 4 + 65536,
    );
    if (decoded.stdout.length !== frame.width * frame.height * 4)
      fail('MEDIA_DECODE_FAILED', 'WebP 解码帧大小不匹配。');
    for (let y = 0; y < frame.height; y++) {
      for (let x = 0; x < frame.width; x++) {
        const src = (y * frame.width + x) * 4,
          dst = ((y + frame.y) * width + x + frame.x) * 4;
        const sa = decoded.stdout[src + 3],
          da = canvas[dst + 3];
        if (frame.flags & 2 || sa === 255) decoded.stdout.copy(canvas, dst, src, src + 4);
        else if (sa > 0) {
          const alpha = sa * 255 + da * (255 - sa);
          for (let channel = 0; channel < 3; channel++)
            canvas[dst + channel] = Math.round(
              (decoded.stdout[src + channel] * sa * 255 + canvas[dst + channel] * da * (255 - sa)) /
                alpha,
            );
          canvas[dst + 3] = Math.round(alpha / 255);
        }
      }
      if (y % 64 === 63) {
        input.signal.throwIfAborted();
        await yieldEventLoop();
      }
    }
    const name = `frame-${String(index).padStart(4, '0')}.png`,
      encoded = await rgbaPng(canvas, width, height);
    totalBytes += encoded.length;
    if (totalBytes > MAX_STAGING_BYTES)
      fail('MEDIA_OUTPUT_LIMIT', '动画解码中间文件超过 128 MiB，请降低分辨率或缩短动画。');
    await fs.writeFile(path.join(input.stagingDirectory, name), encoded);
    manifest.push(`file '${name}'`, `duration ${(frame.duration / 1000).toFixed(3)}`);
    if (frame.flags & 1)
      for (let y = 0; y < frame.height; y++)
        for (let x = 0; x < frame.width; x++)
          background.copy(canvas, ((y + frame.y) * width + x + frame.x) * 4);
  }
  manifest.push(`file 'frame-${String(frames.length - 1).padStart(4, '0')}.png'`);
  const filename = path.join(input.stagingDirectory, 'frames.ffconcat');
  await fs.writeFile(filename, manifest.join('\n') + '\n');
  return filename;
}

export function createAnimationMediaProcessor(
  configured: Partial<ToolPaths> = {},
): AnimationMediaProcessor {
  return async (original) => {
    const signal = AbortSignal.any([original.signal, AbortSignal.timeout(180_000)]),
      input = { ...original, signal };
    try {
      const { bytes, mime_type, stagingDirectory, onPhase } = input;
      onPhase('checking');
      if (!bytes.length || bytes.length > MAX_ANIMATION_MEDIA_BYTES)
        fail('MEDIA_SIZE_LIMIT', '每个媒体文件必须在 1 字节到 20 MiB 之间。');
      if (animationMediaMime(bytes) !== mime_type)
        fail('MEDIA_TYPE_MISMATCH', '文件真实格式与声明的媒体类型不一致。');
      const tools = await findAnimationMediaTools(signal, configured);
      const source = path.join(
        stagingDirectory,
        'source.' +
          {
            'video/mp4': 'mp4',
            'video/webm': 'webm',
            'image/gif': 'gif',
            'image/webp': 'webp',
            'image/png': 'png',
            'image/jpeg': 'jpg',
          }[mime_type],
      );
      await fs.writeFile(source, bytes, { mode: 0o600 });
      onPhase('probing');
      const webp = webpAnimation(bytes);
      let duration: number | null = webp?.duration ?? null,
        animated = !!webp;
      let preserveAlpha = ['image/webp', 'image/png', 'image/gif'].includes(mime_type);
      let sourceArgs: string[];
      if (webp) {
        onPhase('decoding');
        sourceArgs = [
          ...inputSafety,
          '-f',
          'concat',
          '-safe',
          '1',
          '-i',
          await composeWebp(webp, tools, input),
        ];
      } else {
        const metadata = await probe(tools, source, signal),
          video = metadata.streams?.find((stream) => stream.codec_type === 'video');
        if (!video) fail('MEDIA_DECODE_FAILED', '媒体没有可显示的视频或图片内容。');
        if (!video.width || !video.height)
          fail('MEDIA_DECODE_FAILED', '媒体无法解析出有效的图像尺寸。');
        dimensions(video.width, video.height);
        const seconds = Number(video.duration ?? metadata.format?.duration);
        duration = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
        if (duration !== null && duration > MAX_ANIMATION_DURATION_MS)
          fail('MEDIA_DURATION_LIMIT', '动画不能超过 120 秒。');
        if (Number(video.nb_frames) > MAX_ANIMATION_FRAMES)
          fail('MEDIA_FRAME_LIMIT', '动画不能超过 3600 帧。');
        const alphaDecoder =
          video.tags?.alpha_mode === '1'
            ? video.codec_name === 'vp9'
              ? ['-c:v', 'libvpx-vp9']
              : video.codec_name === 'vp8'
                ? ['-c:v', 'libvpx']
                : []
            : [];
        preserveAlpha ||=
          video.tags?.alpha_mode === '1' ||
          /^(?:yuva|rgba|bgra|argb|abgr|gbrap)/.test(video.pix_fmt ?? '');
        sourceArgs = [...inputSafety, '-threads', '1', ...alphaDecoder, '-i', source];
        onPhase('decoding');
        const decoded = await transcode(
          tools,
          [
            ...sourceArgs,
            ...outputSafety,
            '-frames:v',
            String(MAX_ANIMATION_FRAMES + 1),
            '-threads',
            '1',
            '-progress',
            'pipe:1',
            '-f',
            'null',
            '-',
          ],
          signal,
        );
        const progress = decoded.stdout.toString('utf8');
        const frames = Math.max(
          0,
          ...[...progress.matchAll(/^frame=(\d+)\r?$/gm)].map((match) => Number(match[1])),
        );
        const decodedMs = Math.max(
          0,
          ...[...progress.matchAll(/^out_time_us=(\d+)\r?$/gm)].map(
            (match) => Number(match[1]) / 1000,
          ),
        );
        if (frames < 1) fail('MEDIA_DECODE_FAILED', '文件中没有可以解码的图像帧。');
        if (frames > MAX_ANIMATION_FRAMES) fail('MEDIA_FRAME_LIMIT', '动画不能超过 3600 帧。');
        if (decodedMs > MAX_ANIMATION_DURATION_MS + 50)
          fail('MEDIA_DURATION_LIMIT', '动画不能超过 120 秒。');
        animated = frames > 1;
        if (animated) duration ??= Math.max(1, Math.round(decodedMs));
        else duration = null;
      }
      signal.throwIfAborted();
      const content = path.join(stagingDirectory, animated ? 'content.webm' : 'content.png');
      const pixelFormat = preserveAlpha ? 'yuva420p' : 'yuv420p';
      const quality = preserveAlpha ? ['-lossless', '1'] : ['-crf', '34'];
      const output = animated
        ? [
            '-vf',
            `${scale(768)},fps=30,format=${pixelFormat}`,
            '-c:v',
            'libvpx-vp9',
            '-pix_fmt',
            pixelFormat,
            '-b:v',
            '0',
            ...quality,
            '-deadline',
            'realtime',
            '-cpu-used',
            '5',
            '-auto-alt-ref',
            '0',
            '-t',
            String(duration! / 1000),
            '-frames:v',
            String(MAX_ANIMATION_FRAMES),
          ]
        : [
            '-vf',
            "scale=w='min(1024,iw)':h='min(1024,ih)':force_original_aspect_ratio=decrease,format=rgba",
            '-frames:v',
            '1',
            '-c:v',
            'png',
          ];
      onPhase('normalizing');
      await transcode(
        tools,
        [
          ...sourceArgs,
          ...outputSafety,
          ...output,
          '-threads',
          '1',
          '-fs',
          String(MAX_ANIMATION_MEDIA_BYTES + 1),
          content,
        ],
        signal,
      );
      const contentBytes = await readBounded(content),
        normalized = await probe(tools, content, signal, true);
      const video = normalized.streams?.find((stream) => stream.codec_type === 'video');
      if (
        !video ||
        !Number.isFinite(Number(video.nb_read_frames)) ||
        Number(video.nb_read_frames) < 1
      )
        fail('MEDIA_DECODE_FAILED', '规范化后的文件无法解码。');
      dimensions(video.width ?? 0, video.height ?? 0);
      if (animated) {
        const actualDuration = Math.round(
          Number(normalized.format?.duration ?? video.duration) * 1000,
        );
        if (
          !Number.isFinite(actualDuration) ||
          Math.abs(actualDuration - duration!) > 150 ||
          Number(video.nb_read_frames) > MAX_ANIMATION_FRAMES
        )
          fail('MEDIA_OUTPUT_LIMIT', '转换输出不完整或超过时长限制。');
        duration = actualDuration;
      }
      const normalizedInput = [
        ...inputSafety,
        '-threads',
        '1',
        ...(animated ? ['-c:v', 'libvpx-vp9'] : []),
        '-i',
        content,
      ];
      const poster = path.join(stagingDirectory, 'poster.png');
      onPhase('poster');
      await transcode(
        tools,
        [
          ...normalizedInput,
          ...outputSafety,
          '-vf',
          "scale=w='min(512,iw)':h='min(512,ih)':force_original_aspect_ratio=decrease,format=rgba",
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-fs',
          String(MAX_ANIMATION_MEDIA_BYTES + 1),
          poster,
        ],
        signal,
      );
      const compact = path.join(stagingDirectory, animated ? 'compact.webm' : 'compact.png');
      onPhase('compact');
      const compactOutput = animated
        ? [
            '-vf',
            `${scale(192)},fps=15,format=${pixelFormat}`,
            '-c:v',
            'libvpx-vp9',
            '-pix_fmt',
            pixelFormat,
            '-b:v',
            '0',
            ...(preserveAlpha ? ['-lossless', '1'] : ['-crf', '38']),
            '-deadline',
            'realtime',
            '-cpu-used',
            '5',
            '-auto-alt-ref',
            '0',
            '-frames:v',
            String(MAX_ANIMATION_FRAMES),
          ]
        : [
            '-vf',
            "scale=w='min(192,iw)':h='min(192,ih)':force_original_aspect_ratio=decrease,format=rgba",
            '-frames:v',
            '1',
          ];
      await transcode(
        tools,
        [
          ...normalizedInput,
          ...outputSafety,
          ...compactOutput,
          '-threads',
          '1',
          '-fs',
          String(MAX_ANIMATION_MEDIA_BYTES + 1),
          compact,
        ],
        signal,
      );
      const normalizedMime = animated ? ('video/webm' as const) : ('image/png' as const);
      return {
        content: contentBytes,
        mime_type: normalizedMime,
        poster: await readBounded(poster),
        compact: await readBounded(compact),
        compact_mime_type: normalizedMime,
        width: video.width!,
        height: video.height!,
        duration_ms: duration,
        animated,
      };
    } catch (error) {
      if (!original.signal.aborted && signal.aborted)
        fail('MEDIA_PROCESSING_TIMEOUT', '媒体处理超过三分钟，请缩短动画或降低分辨率后重试。');
      throw error;
    }
  };
}
