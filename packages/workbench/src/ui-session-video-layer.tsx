import { useCallback, useEffect, useRef, useState, type RefObject, type VideoHTMLAttributes } from 'react';
import { selectSessionAvatarSource } from './lib-session-avatar-assets.ts';

export interface SessionAvatarSurface { cssWidth: number; pixelRatio: number; portrait: boolean; half: boolean }

/** The strip can override nominal avatar dimensions, so measure the actual display surface. */
export function useSessionAvatarSurface(
  container: RefObject<HTMLElement | null>,
  size: number,
  framing: string,
  half = false,
): SessionAvatarSurface {
  const [cssWidth, setCssWidth] = useState(size);
  const [pixelRatio, setPixelRatio] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const resize = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setCssWidth(entry.contentRect.width);
    });
    resize.observe(element);
    return () => resize.disconnect();
  }, [container]);
  useEffect(() => {
    let density = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    const update = () => {
      setPixelRatio(window.devicePixelRatio || 1);
      density.removeEventListener('change', update);
      density = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      density.addEventListener('change', update);
    };
    density.addEventListener('change', update);
    window.addEventListener('resize', update);
    return () => { density.removeEventListener('change', update); window.removeEventListener('resize', update); };
  }, []);
  return { cssWidth, pixelRatio, portrait: framing === 'portrait', half };
}

interface SessionVideoLayerProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src' | 'poster' | 'ref'> {
  source: string;
  poster?: string;
  activated: boolean;
  surface: SessionAvatarSurface;
  slotIndex: 0 | 1;
  slotRefs: RefObject<[HTMLVideoElement | null, HTMLVideoElement | null]>;
}

// Chromium gives a hidden, paused <video> that is only preloading the lowest request
// priority. While the app's long-lived event streams are open it can wait in the queue
// for 15 s or more, so the next state shows its poster instead of moving. The small
// session variants are fetched once as ordinary requests and played from memory.
// On macOS WKWebView / Safari, AVFoundation can stall on blob: MP4 URLs and does not
// need this Chromium-specific workaround, so keep native loopback HTTP URLs there.
const useBlobPrefetch =
  typeof navigator === 'undefined' ||
  !/AppleWebKit/i.test(navigator.userAgent) ||
  /Chrome|Chromium|Edg\//i.test(navigator.userAgent);
const clipBlobs = new Map<string, { url?: string; promise: Promise<string | undefined> }>();
const MAX_CONCURRENT_PREFETCH = 2;
let activePrefetches = 0;
const prefetchQueue: Array<() => void> = [];

function acquirePrefetchSlot(): Promise<void> {
  if (activePrefetches < MAX_CONCURRENT_PREFETCH) {
    activePrefetches += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    prefetchQueue.push(() => {
      activePrefetches += 1;
      resolve();
    });
  });
}

function releasePrefetchSlot() {
  activePrefetches = Math.max(0, activePrefetches - 1);
  prefetchQueue.shift()?.();
}

function prefetchClip(url: string): Promise<string | undefined> {
  const existing = clipBlobs.get(url);
  if (existing) return existing.promise;
  const entry: { url?: string; promise: Promise<string | undefined> } = { promise: Promise.resolve(undefined) };
  entry.promise = acquirePrefetchSlot()
    .then(() =>
      fetch(url, { credentials: 'same-origin' })
        .then((response) => response.ok ? response.blob() : Promise.reject(new Error('HTTP ' + response.status)))
        .then((blob) => (entry.url = URL.createObjectURL(blob)))
        .catch(() => { clipBlobs.delete(url); return undefined; })
        .finally(releasePrefetchSlot),
    );
  clipBlobs.set(url, entry);
  return entry.promise;
}

/** Warm every clip a character may switch to, at the variant this surface will play. */
export function usePrefetchSessionClips(sources: readonly string[], surface: SessionAvatarSurface, enabled: boolean) {
  const key = sources.join('|');
  useEffect(() => {
    if (!useBlobPrefetch || !enabled || !surface.portrait) return;
    for (const source of key.split('|')) {
      const variant = source ? selectSessionAvatarSource(source, surface.cssWidth, surface.pixelRatio, surface.half) : undefined;
      if (variant) void prefetchClip(variant.src);
    }
  }, [key, enabled, surface.portrait, surface.cssWidth, surface.pixelRatio, surface.half]);
}

/** Preserve semantic clip identity and playback time when switching display-resolution variants. */
export function SessionVideoLayer({ source, poster, activated, surface, slotIndex, slotRefs, onLoadedMetadata, onError, ...props }: SessionVideoLayerProps) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const nodeRef = useRef<HTMLVideoElement | null>(null);
  const saved = useRef({ source: '', time: 0 });
  const variant = surface.portrait ? selectSessionAvatarSource(source, surface.cssWidth, surface.pixelRatio, surface.half) : undefined;
  const prepared = variant && failedSource !== variant.src ? variant : undefined;
  const mediaSource = prepared?.src ?? source;
  // The playable URL is fixed per variant so a fetch finishing later never restarts a
  // clip that is already playing; it only replaces a network URL that has no data yet.
  const playable = useRef({ source: '', url: '' });
  if (playable.current.source !== mediaSource)
    playable.current = { source: mediaSource, url: (useBlobPrefetch && prepared && clipBlobs.get(mediaSource)?.url) || mediaSource };
  const [, upgraded] = useState(0);
  const hasPrepared = !!prepared;
  useEffect(() => {
    if (!useBlobPrefetch || !hasPrepared || playable.current.url !== mediaSource) return;
    let live = true;
    void prefetchClip(mediaSource).then((url) => {
      const node = nodeRef.current;
      if (!live || !url || playable.current.source !== mediaSource || (node && node.readyState >= 2)) return;
      playable.current = { source: mediaSource, url };
      upgraded((n) => n + 1);
    });
    return () => { live = false; };
  }, [mediaSource, hasPrepared]);
  const attach = useCallback((node: HTMLVideoElement | null) => {
    const old = nodeRef.current;
    if (!node && old) saved.current = { source: old.dataset.originalSource ?? '', time: old.currentTime };
    nodeRef.current = node;
    slotRefs.current[slotIndex] = node;
  }, [slotIndex, slotRefs]);
  return <video disablePictureInPicture onContextMenu={(event) => event.preventDefault()} {...props} key={mediaSource} ref={attach}
    src={activated && mediaSource ? playable.current.url : undefined} poster={prepared?.poster ?? poster}
    data-original-source={source} data-preframed={!!prepared} data-source-pixels={prepared?.width}
    onLoadedMetadata={(event) => {
      const video = event.currentTarget;
      if (saved.current.source === source && saved.current.time > 0 && Number.isFinite(video.duration) && video.duration > 0) {
        // A completed one-shot must not replay because the monitor or strip width changed.
        video.currentTime = props.loop ? saved.current.time % video.duration : Math.min(saved.current.time, video.duration);
      }
      onLoadedMetadata?.(event);
    }}
    onError={(event) => {
      if (prepared) setFailedSource(prepared.src);
      else onError?.(event);
    }} />;
}
