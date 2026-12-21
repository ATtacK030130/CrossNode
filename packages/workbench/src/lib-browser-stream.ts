/**
 * Live browser stream protocol helpers (pure; no React, no owner API client).
 *
 * One WebSocket per mounted LiveBrowser carries both directions:
 * - Server -> client: JSON text frames (`state`, `error`, `ack`, legacy base64 `frame`) and binary
 *   frames `[uint32 BE headerLen][UTF-8 JSON header][raw JPEG/PNG bytes]`.
 * - Client -> server: JSON `input` / `control` / `viewport` requests, each with an `id` that the
 *   server echoes in an `ack`.
 *
 * Replay safety: a request that was never written to an open socket may always fall back to the
 * HTTP RPC. A request that was written but whose ack was lost has an unknown outcome; only
 * idempotent requests (control, viewport) may then be retried over HTTP. Input never is.
 */

export type BrowserFrameMime = 'image/jpeg' | 'image/png';

export interface BrowserBinaryFrameHeader {
  type: 'frame';
  browser_id?: string;
  sequence: number;
  mime_type: BrowserFrameMime;
  quality?: number;
  width: number;
  height: number;
  viewport_width?: number;
  viewport_height?: number;
  viewport_epoch: number;
  page_revision: number;
  at?: string;
  state?: unknown;
}

/** Same receive ceiling the text/NDJSON paths already enforce. */
export const MAX_BROWSER_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_FRAME_HEADER_BYTES = 256 * 1024;
const FRAME_MIMES = new Set<string>(['image/jpeg', 'image/png']);

export class BrowserFrameDecodeError extends Error {
  readonly code = 'BROWSER_FRAME_INVALID';
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Decode one binary stream frame. Throws `BrowserFrameDecodeError` on any malformed input. */
export function decodeBrowserBinaryFrame(data: ArrayBuffer): {
  header: BrowserBinaryFrameHeader;
  bytes: Uint8Array<ArrayBuffer>;
} {
  if (!(data instanceof ArrayBuffer) || data.byteLength < 5)
    throw new BrowserFrameDecodeError('Browser frame is truncated.');
  if (data.byteLength > MAX_BROWSER_FRAME_BYTES)
    throw new BrowserFrameDecodeError('Browser frame exceeds the receive limit.');
  const headerLength = new DataView(data).getUint32(0, false);
  if (headerLength === 0 || headerLength > MAX_FRAME_HEADER_BYTES || 4 + headerLength >= data.byteLength)
    throw new BrowserFrameDecodeError('Browser frame header length is invalid.');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(data, 4, headerLength)));
  } catch {
    throw new BrowserFrameDecodeError('Browser frame header is not valid JSON.');
  }
  if (!raw || typeof raw !== 'object') throw new BrowserFrameDecodeError('Browser frame header is invalid.');
  const header = raw as Record<string, unknown>;
  const mime = header.mime_type === undefined ? 'image/jpeg' : header.mime_type;
  if (
    header.type !== 'frame' ||
    !finite(header.sequence) ||
    !finite(header.width) || header.width <= 0 ||
    !finite(header.height) || header.height <= 0 ||
    !finite(header.viewport_epoch) ||
    !finite(header.page_revision) ||
    typeof mime !== 'string' || !FRAME_MIMES.has(mime) ||
    (header.viewport_width !== undefined && !finite(header.viewport_width)) ||
    (header.viewport_height !== undefined && !finite(header.viewport_height))
  )
    throw new BrowserFrameDecodeError('Browser frame header is invalid.');
  return {
    header: { ...(header as unknown as BrowserBinaryFrameHeader), mime_type: mime as BrowserFrameMime },
    bytes: new Uint8Array(data, 4 + headerLength),
  };
}

/** Error for a request routed over the stream socket. */
export class BrowserStreamRequestError extends Error {
  readonly code: string;
  /** The request was written to the socket (the server may have acted on it). */
  readonly sent: boolean;
  /** The server answered with an explicit rejection (`ack ok:false`). */
  readonly rejected: boolean;
  constructor(code: string, message: string, sent: boolean, rejected = false) {
    super(message);
    this.code = code;
    this.sent = sent;
    this.rejected = rejected;
  }
}

type SocketLike = { readyState: number; send(data: string): void };
type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void; timer: ReturnType<typeof setTimeout> };
const SOCKET_OPEN = 1;

/** Correlates stream requests with `{ type: 'ack', id }` replies. */
export class BrowserStreamRequests {
  private nextId = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly timeoutMs: number;
  private readonly prefix: string;

  constructor(timeoutMs = 15_000, prefix = 'w') {
    this.timeoutMs = timeoutMs;
    this.prefix = prefix;
  }

  get size(): number {
    return this.pending.size;
  }

  request<T>(
    socket: SocketLike | null | undefined,
    message: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T> {
    if (!socket || socket.readyState !== SOCKET_OPEN)
      return Promise.reject(
        new BrowserStreamRequestError('BROWSER_STREAM_UNAVAILABLE', 'Browser stream is not connected.', false),
      );
    const id = this.prefix + ++this.nextId;
    const effectiveTimeout = timeoutMs ?? this.timeoutMs;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new BrowserStreamRequestError('BROWSER_STREAM_LOST', 'Browser stream did not confirm the request.', true));
      }, effectiveTimeout);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        socket.send(JSON.stringify({ ...message, id }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new BrowserStreamRequestError('BROWSER_STREAM_UNAVAILABLE', 'Browser stream is not connected.', false));
      }
    });
  }

  /** Settles a pending request from a server message. Returns true when the message was an ack. */
  settle(message: unknown): boolean {
    if (!message || typeof message !== 'object') return false;
    const ack = message as { type?: unknown; id?: unknown; ok?: unknown; state?: unknown; error?: { code?: unknown; message?: unknown } };
    if (ack.type !== 'ack' || typeof ack.id !== 'string') return false;
    const entry = this.pending.get(ack.id);
    if (!entry) return true;
    this.pending.delete(ack.id);
    clearTimeout(entry.timer);
    if (ack.ok === true) entry.resolve(ack.state);
    else
      entry.reject(
        new BrowserStreamRequestError(
          typeof ack.error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(ack.error.code)
            ? ack.error.code
            : 'BROWSER_STREAM_REJECTED',
          typeof ack.error?.message === 'string' && ack.error.message
            ? ack.error.message.slice(0, 2000)
            : 'The browser rejected the request.',
          true,
          true,
        ),
      );
    return true;
  }

  /** The socket closed: every in-flight request has an unknown outcome. */
  failAll(): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(
        new BrowserStreamRequestError('BROWSER_STREAM_LOST', 'Browser stream closed before confirming the request.', true),
      );
    }
  }
}

/**
 * Prefer the stream socket, falling back to the HTTP RPC when that is safe:
 * never-sent requests always fall back; lost-after-send only when `replayable`.
 * Explicit server rejections are final.
 */
export async function viaBrowserStream<T>(
  stream: () => Promise<T>,
  rpc: () => Promise<T>,
  replayable: boolean,
): Promise<T> {
  try {
    return await stream();
  } catch (error) {
    if (error instanceof BrowserStreamRequestError && !error.rejected && (!error.sent || replayable)) return rpc();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Viewport presets and HiDPI
// ---------------------------------------------------------------------------

export type BrowserViewportPresetId = 'fit' | 'desktop' | 'laptop' | 'tablet' | 'mobile';

export const BROWSER_VIEWPORT_PRESETS: Readonly<Record<Exclude<BrowserViewportPresetId, 'fit'>, { width: number; height: number }>> = {
  desktop: { width: 1440, height: 900 },
  laptop: { width: 1280, height: 800 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
};

/** Viewport bounds accepted by `task_browsers.viewport` / stream `viewport` requests. */
export const BROWSER_VIEWPORT_LIMITS = { minWidth: 320, maxWidth: 1600, minHeight: 240, maxHeight: 1200 } as const;

/** Physical pixel ratio for crisp frames, clamped to the backend's 1–3 range. */
export function browserDeviceScale(ratio: number | undefined = globalThis.devicePixelRatio): number {
  const value = typeof ratio === 'number' && Number.isFinite(ratio) ? ratio : 1;
  return Math.round(Math.min(Math.max(value, 1), 3) * 100) / 100;
}

/** Target viewport for a preset or (for `fit`) the panel's CSS size. */
export function browserViewportTarget(
  mode: BrowserViewportPresetId,
  panel: { width: number; height: number } | null,
  deviceScale: number,
): { width: number; height: number; device_scale_factor: number } | null {
  if (mode !== 'fit') return { ...BROWSER_VIEWPORT_PRESETS[mode], device_scale_factor: deviceScale };
  if (!panel || !(panel.width > 0) || !(panel.height > 0)) return null;
  const { minWidth, maxWidth, minHeight, maxHeight } = BROWSER_VIEWPORT_LIMITS;
  return {
    width: Math.max(minWidth, Math.min(maxWidth, Math.round(panel.width))),
    height: Math.max(minHeight, Math.min(maxHeight, Math.round(panel.height))),
    device_scale_factor: deviceScale,
  };
}

/** Which preset (if any) the current viewport corresponds to. */
export function matchBrowserViewportPreset(
  width: number | undefined,
  height: number | undefined,
): Exclude<BrowserViewportPresetId, 'fit'> | null {
  for (const [id, preset] of Object.entries(BROWSER_VIEWPORT_PRESETS))
    if (preset.width === width && preset.height === height) return id as Exclude<BrowserViewportPresetId, 'fit'>;
  return null;
}

/** `1280×800 · 2x` (whole CSS pixels; DPR shown with up to two decimals, trailing zeros trimmed). */
export function formatBrowserStreamSize(
  width: number | undefined,
  height: number | undefined,
  deviceScale: number | undefined,
): string {
  if (!finite(width) || !finite(height)) return '—';
  const scale = finite(deviceScale) && deviceScale > 0 ? deviceScale : 1;
  return `${Math.round(width)}×${Math.round(height)} · ${String(Math.round(scale * 100) / 100)}x`;
}

/**
 * Decide whether the canvas backing store should be reallocated before drawing `next`.
 * - Always resize when empty, when the CSS viewport changed (allowing both grow and shrink),
 *   or when a sharper frame arrives for the same CSS viewport.
 * - Keep the existing sharper backing store if a smaller emergency fallback frame arrives
 *   for the same CSS viewport so GPU textures never thrash.
 */
export function resolveBrowserCanvasResize(
  current: { width: number; height: number; viewportWidth: number; viewportHeight: number },
  next: { bitmapWidth: number; bitmapHeight: number; viewportWidth: number; viewportHeight: number },
): boolean {
  if (current.width === 0 || current.height === 0) return true;
  const viewportSizeChanged =
    next.viewportWidth !== current.viewportWidth || next.viewportHeight !== current.viewportHeight;
  if (viewportSizeChanged) {
    return next.bitmapWidth !== current.width || next.bitmapHeight !== current.height;
  }
  return next.bitmapWidth > current.width || next.bitmapHeight > current.height;
}

/** Use lossless 1:1 draw when sizes match, and high-quality smoothing whenever scaling. */
export function selectBrowserSmoothingQuality(
  bitmapWidth: number,
  bitmapHeight: number,
  canvasWidth: number,
  canvasHeight: number,
): 'high' | null {
  return bitmapWidth !== canvasWidth || bitmapHeight !== canvasHeight ? 'high' : null;
}
