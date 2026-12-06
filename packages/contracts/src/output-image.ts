import { z } from 'zod';
import {nativeAgentSourceSchema} from './native-subagents.ts';

export const MAX_OUTPUT_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_OUTPUT_IMAGE_TOTAL_BYTES = 100 * 1024 * 1024;
export const MAX_OUTPUT_IMAGES = 32;
export const outputImageMime = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const outputImageSourceSchema = z.object({
  // A generated sidecar in this runtime's owned cwd, never an arbitrary path.
  filename: z.string().regex(/^crossnode-output-[a-f0-9]{32}\.(png|jpg|webp|gif)$/),
  mime_type: outputImageMime,
  bytes: z.number().int().positive().max(MAX_OUTPUT_IMAGE_BYTES),
  sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  width: z.number().int().positive().max(16384).optional(),
  height: z.number().int().positive().max(16384).optional(),
}).strict();
export const outputImageEventSchema = z.object({
  id: z.string().min(1).max(512),
  status: z.enum(['generating', 'completed', 'failed', 'cancelled', 'unavailable']),
  agent_source: nativeAgentSourceSchema.optional(),
  source: outputImageSourceSchema.optional(),
  preview: z.boolean().optional(),
  error: z.object({code:z.string().max(100), message:z.string().max(500)}).strict().optional(),
}).strict();
export type OutputImageEvent = z.infer<typeof outputImageEventSchema>;
export type OutputImageSource = z.infer<typeof outputImageSourceSchema>;

/** Sniff raster bytes. SVG/HTML and renamed arbitrary files never become inline images. */
export function outputImageType(bytes: Uint8Array): z.infer<typeof outputImageMime> | undefined {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 24 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('ascii',0,4) === 'RIFF' && b.toString('ascii',8,12) === 'WEBP') return 'image/webp';
  if (b.length >= 10 && ['GIF87a','GIF89a'].includes(b.toString('ascii',0,6))) return 'image/gif';
}
