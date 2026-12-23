import { useEffect, useState } from 'react';
import type { StepImage } from './lib-media-tools.ts';

/** The original project file, streamed as is. The preview route only ever returns a still frame. */
export const projectMediaUrl = (projectId: string, path: string) =>
  '/api/v1/project-media?' + new URLSearchParams({ project_id: projectId, path });

/** Whether the first bytes of a file announce an animation: any GIF, or a WebP with the ANIM flag. */
export function announcesMotion(head: Uint8Array): boolean {
  const text = (start: number, end: number) => String.fromCharCode(...head.subarray(start, end));
  if (/^GIF8[79]a$/.test(text(0, 6))) return true;
  return text(0, 4) === 'RIFF' && text(8, 16) === 'WEBPVP8X' && (head[20] & 0x02) !== 0;
}

const MAX_MOTION_BYTES = 48 * 1024 * 1024;
/** Tiles load without being asked for, so they take on less than an opened picture does. */
export const MAX_TILE_MOTION_BYTES = 8 * 1024 * 1024;
const MAX_KNOWN = 256;
/** Size of each file found to be animated; 0 for a still. */
const known = new Map<string, number>();

export function resetStepImageMotionForTest() {
  known.clear();
}

async function probe(url: string) {
  const response = await fetch(url, { headers: { Range: 'bytes=0-63' } });
  const size = Number(/\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1] ?? Infinity);
  // Without a range answer the body is the whole file: drop it rather than download it to look.
  if (response.status !== 206) await response.body?.cancel();
  const moving = response.status === 206 && announcesMotion(new Uint8Array(await response.arrayBuffer()));
  known.set(url, moving ? size : 0);
  while (known.size > MAX_KNOWN) known.delete(known.keys().next().value!);
}

/**
 * The playable original of an animated image, once it is known to be one. Tool receipts and
 * thumbnails hold a single frame, so the animation has to come from the file in the project.
 * Undefined for stills, crops, files outside the project or over `maxBytes`, and while it is
 * still being checked.
 */
export function useStepImageMotion(projectId: string, image: StepImage | undefined, maxBytes = MAX_MOTION_BYTES): string | undefined {
  const url = image && !image.crop && /\.(gif|webp)$/i.test(image.path) ? projectMediaUrl(projectId, image.path) : undefined;
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!url || known.has(url)) return;
    let current = true;
    void probe(url).then(() => { if (current) refresh(value => value + 1); }, () => {});
    return () => { current = false; };
  }, [url]);
  const bytes = url && known.get(url);
  return bytes && bytes <= maxBytes ? url : undefined;
}
