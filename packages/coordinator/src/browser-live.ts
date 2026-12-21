import { createHash } from 'node:crypto';
import type { CDPSession, Page } from 'playwright-core';
import { z } from 'zod';
import { CrossnodeError, id } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import { publicBrowserTarget, serviceBrowserTarget } from './browser-network.ts';
import type { NativeBrowserChange, NativeBrowserControl } from './native-browser-runtime.ts';
import type { BrowserNavigationMode } from './browser-network.ts';
import {
  BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE,
  classifyBrowserFailure,
  isNavigationAbortError,
  isNavigationTimeoutError,
  mapDisplayUrlToRuntime,
  mapRuntimeUrlToDisplay,
  sanitizeBrowserDisplayUrl,
  type BrowserLoadPhase,
  type BrowserNavigationFailure,
  type BrowserPopupNotice,
  type NewWindowRequest,
} from './browser-diagnostics.ts';
import {
  buildElementAtPointExpression,
  computeClippedElementRect,
  extractRawPickBaseline,
  sanitizeRawElementDescriptor,
  toDocumentScreenshotClip,
  type BrowserPickerState,
  type PickedElement,
  type PickedElementRect,
} from './browser-element-picker.ts';
export type {
  BrowserLoadPhase,
  BrowserNavigationFailure,
  BrowserPickerState,
  BrowserPopupNotice,
  NewWindowRequest,
  PickedElement,
  PickedElementRect,
};
function fail(code:string,message:string):never{
  const error=new CrossnodeError(code,message);
  if(code!=='BROWSER_EFFECT_UNKNOWN')markRequestRejected(error);
  throw error;
}

export interface BrowserActor {
  session_id: string;
  expected_revision?: number;
  /** Trusted Host callback; never serialized or accepted from Agent arguments. */
  before_action?: () => void;
}

export interface BrowserLiveState {
  browser_id: string;
  mode: 'agent' | 'taking_over' | 'owner';
  control_epoch: number;
  owner_id: string | null;
  owner_control_mode: 'automatic' | 'explicit' | null;
  controller_session_id: string | null;
  page_revision: number;
  doc_epoch?: number;
  viewport_epoch: number;
  width: number;
  height: number;
  device_scale_factor: number;
  title: string;
  url: string;
  display_url?: string;
  forward_disconnected?: boolean;
  streaming: boolean;
  watchers: number;
  closed: boolean;
  navigation_mode: BrowserNavigationMode;
  presentation?: 'native' | 'stream';
  native_focused?: boolean;
  native_emulated?: boolean;
  can_go_back?: boolean;
  can_go_forward?: boolean;
  loading?: boolean;
  load_phase?: BrowserLoadPhase;
  navigation_id?: number;
  last_error?: BrowserNavigationFailure | null;
  popup_notice?: BrowserPopupNotice | null;
  picker?: BrowserPickerState;
  capabilities?: {
    stop?: boolean;
    navigation_state?: boolean;
    element_picker?: boolean;
  };
  owner_lease_expires_at: string | null;
  agent_lease_expires_at: string | null;
}

/** Pixels are for the Owner viewer only. They never enter the event database. */
export interface BrowserLiveFrame {
  type: 'frame';
  browser_id: string;
  sequence: number;
  data: Buffer;
  mime_type: 'image/jpeg' | 'image/png';
  quality: 'lossless' | 'compressed';
  width: number;
  height: number;
  viewport_width: number;
  viewport_height: number;
  viewport_epoch: number;
  page_revision: number;
  at: string;
  state: BrowserLiveState;
}

/** Remote page clipboard writes bridged back to the controlling Owner viewer. */
export interface BrowserClipboardEvent {
  type: 'clipboard';
  browser_id: string;
  text: string;
  sequence: number;
  at: string;
}

const point = { x: z.number().finite().min(0).max(1600), y: z.number().finite().min(0).max(1200) };
const button = z.enum(['left', 'middle', 'right']).default('left');
export const browserOwnerActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), ...point }).strict(),
  z.object({ type: z.literal('down'), ...point, button }).strict(),
  z.object({ type: z.literal('up'), ...point, button }).strict(),
  z
    .object({
      type: z.literal('wheel'),
      ...point,
      delta_x: z.number().finite().min(-2000).max(2000),
      delta_y: z.number().finite().min(-2000).max(2000),
    })
    .strict(),
  z.object({ type: z.literal('key_down'), key: z.string().min(1).max(80) }).strict(),
  z.object({ type: z.literal('key_up'), key: z.string().min(1).max(80) }).strict(),
  z.object({ type: z.literal('text'), text: z.string().max(16000) }).strict(),
  z.object({ type: z.literal('copy') }).strict(),
  z.object({ type: z.literal('cut') }).strict(),
  z.object({ type: z.literal('release') }).strict(),
  z
    .object({ type: z.literal('history'), direction: z.enum(['back', 'forward', 'reload']) })
    .strict(),
  z
    .object({
      type: z.literal('resize'),
      width: z.number().int().min(320).max(1600),
      height: z.number().int().min(240).max(1200),
    })
    .strict(),
  z.object({ type: z.literal('navigate'), url: z.string().min(1).max(8192) }).strict(),
]);
export const browserOwnerInputSchema = z
  .object({
    owner_id: id,
    control_epoch: z.number().int().positive(),
    viewport_epoch: z.number().int().positive(),
    sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    input: browserOwnerActionSchema,
  })
  .strict();
export type BrowserOwnerInput = z.input<typeof browserOwnerInputSchema>;
export const browserViewportSchema = z.object({
  viewer_id: id,
  width: z.number().int().min(320).max(1600),
  height: z.number().int().min(240).max(1200),
  device_scale_factor: z.number().finite().min(1).max(3),
}).strict();
export type BrowserViewport = z.infer<typeof browserViewportSchema>;
type Input = z.infer<typeof browserOwnerInputSchema>;
type Listener = (frame: BrowserLiveFrame) => void | Promise<void>;
type Viewer = { listener: Listener; busy: boolean; pending?: BrowserLiveFrame; active: boolean };
type CompositorFrame = { data: Buffer; mime?: BrowserLiveFrame['mime_type']; timestamp: number; viewportWidth: number; viewportHeight: number };

const FRAME_INTERVAL = 1000 / 20;
const DIRECT_FRAME_INTERVAL = 1000 / 60;
const DIRECT_FRAME_FALLBACK_MS = 120;
const MAX_CLIPBOARD_CHARS = 256 * 1024;
const CLIPBOARD_BINDING_NAME = '__crossnodeClipboardSync';
const CLIPBOARD_GESTURE_WINDOW_MS = 10_000;
const CLIPBOARD_DEDUPE_WINDOW_MS = 120;

const BROWSER_CLIPBOARD_BRIDGE_SCRIPT = `(() => {
  const FLAG = '__crossnodeClipboardBridgeInstalled';
  if (globalThis[FLAG]) return;
  try {
    Object.defineProperty(globalThis, FLAG, { value: true, configurable: false });
  } catch {
    globalThis[FLAG] = true;
  }

  const emit = (value) => {
    if (typeof value !== 'string' || value.length === 0) return;
    const sync = globalThis[${JSON.stringify(CLIPBOARD_BINDING_NAME)}];
    if (typeof sync !== 'function') return;
    try {
      void sync(value);
    } catch {}
  };

  const readActiveSelection = () => {
    try {
      let active = document.activeElement;
      while (active && active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
        const start = active.selectionStart;
        const end = active.selectionEnd;
        if (typeof start === 'number' && typeof end === 'number' && end > start) {
          return String(active.value || '').slice(start, end);
        }
      }
      const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
      const text = sel ? sel.toString() : '';
      if (text) return text;
    } catch {}
    return '';
  };

  const patchClipboardMethod = (target, name, wrap) => {
    if (!target) return false;
    const orig = target[name];
    if (typeof orig !== 'function') return false;
    const wrapped = wrap(orig);
    try {
      Object.defineProperty(target, name, {
        configurable: true,
        writable: true,
        value: wrapped,
      });
      return true;
    } catch {
      try {
        target[name] = wrapped;
        return true;
      } catch {
        return false;
      }
    }
  };

  const wrapWriteText = (orig) => function writeText(text) {
    const value = text == null ? '' : String(text);
    if (value.length > 0) emit(value);
    return Promise.resolve()
      .then(() => orig.call(this, value))
      .catch(() => undefined);
  };

  const wrapWrite = (orig) => function write(items) {
    const list = Array.isArray(items) ? items : items ? Array.from(items) : [];
    const reads = [];
    for (const item of list) {
      if (
        item &&
        typeof item.getType === 'function' &&
        Array.isArray(item.types) &&
        item.types.includes('text/plain')
      ) {
        reads.push(
          Promise.resolve(item.getType('text/plain'))
            .then((blob) => (blob && typeof blob.text === 'function' ? blob.text() : ''))
            .catch(() => ''),
        );
      }
    }
    const synced = reads.length
      ? Promise.all(reads).then((parts) => {
          const joined = parts.filter(Boolean).join('\\n');
          if (joined) emit(joined);
          return Boolean(joined);
        })
      : Promise.resolve(false);
    return Promise.resolve()
      .then(() => orig.call(this, items))
      .catch(async (error) => {
        if (await synced) return undefined;
        throw error;
      });
  };

  const clipboardProto = typeof globalThis.Clipboard === 'function' ? globalThis.Clipboard.prototype : null;
  const clipboardObj = typeof navigator !== 'undefined' ? navigator.clipboard : null;
  if (!patchClipboardMethod(clipboardProto, 'writeText', wrapWriteText)) {
    patchClipboardMethod(clipboardObj, 'writeText', wrapWriteText);
  }
  if (!patchClipboardMethod(clipboardProto, 'write', wrapWrite)) {
    patchClipboardMethod(clipboardObj, 'write', wrapWrite);
  }

  const onClipboardEvent = (event) => {
    let explicitText = null;
    const selectedAtStart = readActiveSelection();
    const dt = event.clipboardData;
    if (dt && typeof dt.setData === 'function') {
      const origSetData = dt.setData.bind(dt);
      try {
        Object.defineProperty(dt, 'setData', {
          configurable: true,
          value(type, data) {
            const lower = String(type || '').toLowerCase();
            if (lower === 'text/plain' || lower === 'text') {
              explicitText = data == null ? '' : String(data);
            }
            return origSetData(type, data);
          },
        });
      } catch {}
    }
    const finish = () => {
      if (explicitText !== null) {
        if (explicitText.length > 0) emit(explicitText);
        return;
      }
      const selected = selectedAtStart || readActiveSelection();
      if (selected.length > 0) emit(selected);
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(finish);
    else Promise.resolve().then(finish);
  };

  window.addEventListener('copy', onClipboardEvent, true);
  window.addEventListener('cut', onClipboardEvent, true);
})()`;
// Cold Edge composition can take ~500ms. Do not race it with a screenshot
// that temporarily changes DPR; still cover pages that never emit a paint.
const PREVIEW_FIRST_PAINT_FALLBACK_MS = 1000;
const SHARP_FRAME_IDLE_MS = 450;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const OWNER_LEASE_MS = 30000;
const AUTOMATIC_OWNER_IDLE_MS = 2500;
const AGENT_LEASE_MS = 10000;
export const SHARP_CAPTURE_ECHO_WINDOW_MS = 350;
export const SHARP_ECHO_MAX_FRAMES = 4;
export const FULL_DPR_JPEG_QUALITIES = [90, 82, 74] as const;

export function isFullDprFrame(
  frameWidth: number | undefined,
  frameHeight: number | undefined,
  viewportWidth: number,
  viewportHeight: number,
  deviceScaleFactor: number,
): boolean {
  if (!frameWidth || !frameHeight) return false;
  const dpr = Math.max(1, Math.min(3, deviceScaleFactor));
  return (
    frameWidth >= Math.round(viewportWidth * dpr * 0.98) &&
    frameHeight >= Math.round(viewportHeight * dpr * 0.98)
  );
}

/**
 * After a page already exceeded the lossless PNG transport budget, stay on full-DPR JPEG
 * rather than re-triggering doomed PNG captures that bounce Chromium's DPR scale state.
 */
export function shouldScheduleSharpFrame(params: {
  losslessPreview: boolean;
  oversizedPng: boolean;
  fullDprExceedsBudget?: boolean;
  lastFrameWidth?: number;
  lastFrameHeight?: number;
  viewportWidth: number;
  viewportHeight: number;
  deviceScaleFactor: number;
}): boolean {
  if (params.losslessPreview || params.fullDprExceedsBudget) return false;
  if (
    params.oversizedPng &&
    isFullDprFrame(
      params.lastFrameWidth,
      params.lastFrameHeight,
      params.viewportWidth,
      params.viewportHeight,
      params.deviceScaleFactor,
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Suppress transient Chromium DPR-restore echo frames emitted by `Page.captureScreenshot`
 * across all capture modes (PNG, JPEG, oversizedPng, lossless). Only frames strictly below
 * full DPR arriving over an already full-DPR frame inside the echo window are suppressed;
 * genuine full-DPR async paints and out-of-window frames always pass through immediately.
 */
export function shouldSuppressSharpEcho(params: {
  sharpCaptureInFlight: boolean;
  lastSharpCaptureStartAt: number;
  lastSharpCaptureEndAt: number;
  sharpEchoSuppressed: number;
  now: number;
  deviceScaleFactor: number;
  loading: boolean;
  hasLatestFrame: boolean;
  hasLastDamage: boolean;
  lastInteractionAt: number;
  lastNavigationAt: number;
  sameViewportMeta: boolean;
  incomingWidth?: number;
  incomingHeight?: number;
  latestFrameWidth?: number;
  latestFrameHeight?: number;
  viewportWidth: number;
  viewportHeight: number;
}): boolean {
  const withinEchoWindow =
    params.sharpCaptureInFlight ||
    (params.lastSharpCaptureEndAt > 0 &&
      params.now - params.lastSharpCaptureEndAt <= SHARP_CAPTURE_ECHO_WINDOW_MS);
  const dpr = Math.max(1, Math.min(3, params.deviceScaleFactor));
  if (dpr <= 1) return false;
  const latestIsFullDpr = isFullDprFrame(
    params.latestFrameWidth,
    params.latestFrameHeight,
    params.viewportWidth,
    params.viewportHeight,
    dpr,
  );
  const incomingIsFullDpr = isFullDprFrame(
    params.incomingWidth,
    params.incomingHeight,
    params.viewportWidth,
    params.viewportHeight,
    dpr,
  );
  return (
    withinEchoWindow &&
    latestIsFullDpr &&
    !incomingIsFullDpr &&
    params.incomingWidth !== undefined &&
    params.incomingHeight !== undefined &&
    params.sharpEchoSuppressed < SHARP_ECHO_MAX_FRAMES &&
    !params.loading &&
    params.hasLatestFrame &&
    params.hasLastDamage &&
    params.lastInteractionAt < params.lastSharpCaptureStartAt &&
    params.lastNavigationAt < params.lastSharpCaptureStartAt &&
    params.sameViewportMeta
  );
}
const MAX_QUEUE = 64;

/**
 * One page, one input queue. Control changes fence queued work immediately and
 * acknowledge the new controller only after in-flight work and key releases.
 */
export class BrowserLive {
  private readonly page: Page;
  private readonly preferLossless: boolean;
  private oversizedPng = false;
  private fullDprExceedsBudget = false;
  private readonly native?: NativeBrowserControl;
  private offNative?: () => void;
  private nativeViewport?: { width: number; height: number; device_scale_factor: number };
  private emulatedViewport?: { width: number; height: number; device_scale_factor: number };
  private readonly browserId: string;
  private readonly origin: string;
  private readonly displayOrigin?: string;
  private readonly navigationMode: BrowserNavigationMode;
  private readonly networkFailure?: () => string | { code?: string; message?: string } | null | undefined;
  private readonly onNewWindow?: (request: NewWindowRequest) => unknown;
  private onNavigationHook?: () => void;
  private forwardDisconnected = false;
  private readonly record: (kind: string, data: unknown) => void;
  private mode: BrowserLiveState['mode'] = 'agent';
  private controlEpoch = 1;
  private viewportEpoch = 1;
  private pageRevision = 1;
  private docEpoch = 1;
  private isMobileEmulated = false;
  private ownerId: string | null = null;
  private ownerExpires = 0;
  private automaticOwner = false;
  private deviceScaleFactor = 1;
  private viewportChanging = false;
  private viewportChangedAt = Date.now();
  private devtools?: Promise<CDPSession>;
  private streamObserverAttached = false;
  private cdpScreencastSession?: CDPSession;
  private cdpScreencastHandler?: (params: {
    data: string;
    sessionId: number;
    metadata?: {
      deviceWidth?: number;
      deviceHeight?: number;
      scrollOffsetX?: number;
      scrollOffsetY?: number;
      timestamp?: number;
    };
  }) => void;
  private screencastTransition: Promise<void> = Promise.resolve();
  private mainFrameId?: string;
  private captureTail: Promise<void> = Promise.resolve();
  private agentId: string | null = null;
  private agentExpires = 0;
  private title = '';
  private titleRefresh?: Promise<void>;
  private lastTitleReadAt = 0;
  private canGoBack = false;
  private canGoForward = false;
  private hasHistoryState = false;
  private historyRefresh?: Promise<void>;
  private loading = false;
  private loadPhase: BrowserLoadPhase = 'idle';
  private navigationId = 1;
  private activeNavigationId = 0;
  private activeNavigationAbort?: () => void;
  private sawFrameStartForNavId = false;
  private stoppedNavigationIds = new Set<number>();
  private lastError: BrowserNavigationFailure | null = null;
  private popupNotice: BrowserPopupNotice | null = null;
  private recentWindowOpen: Array<{ url: string; windowName: string; windowFeatures: string[]; userGesture: boolean; at: number }> = [];
  private lastMiddleClickAt = 0;
  private lastUserGestureAt = 0;
  private pickerActive = false;
  private pickerStrategy?: 'overlay' | 'dom' | 'stream';
  private pickerPageRevision = 1;
  private pickerViewportEpoch = 1;
  private pickerPicked: PickedElement | null = null;
  private pickerBaseline: {
    pageRevision: number;
    viewportEpoch: number;
    pageX: number;
    pageY: number;
    rect: PickedElementRect;
    selector?: string;
    crossOriginFrame?: boolean;
    inTopDocument: boolean;
  } | null = null;
  private stateListeners = new Set<(state: BrowserLiveState) => void>();
  private clipboardListeners = new Set<(event: BrowserClipboardEvent) => void>();
  private clipboardBridgePromise?: Promise<void>;
  private clipboardSequence = 0;
  private lastClipboardText = '';
  private lastClipboardAt = 0;
  private closed = false;
  private closePromise?: Promise<void>;
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;
  private keys = new Set<string>();
  private buttons = new Set<'left' | 'middle' | 'right'>();
  private inputs = new Map<number, { hash: string; promise: Promise<BrowserLiveState> }>();
  private lastInput = 0;
  private viewers = new Set<Viewer>();
  private streamRunning = false;
  private streamTransition: Promise<void> = Promise.resolve();
  private streamGeneration = 0;
  private frameSequence = 0;
  private lastFrameAt = 0;
  private latestFrame?: BrowserLiveFrame;
  private lastDamage?: Buffer;
  private lastDamageMeta?: {
    deviceWidth?: number;
    deviceHeight?: number;
    scrollOffsetX?: number;
    scrollOffsetY?: number;
  };
  private lastDirectFrameAt = 0;
  private directFrame?: { raw: CompositorFrame; state: BrowserLiveState; size: { width: number; height: number } };
  private directFrameTimer?: ReturnType<typeof setTimeout>;
  private captureWanted = false;
  private captureBusy = false;
  private lastInteractionAt = 0;
  private lastInputDoneAt = 0;
  private lastNavigationAt = 0;
  private lastSharpCaptureStartAt = 0;
  private lastSharpCaptureEndAt = 0;
  private sharpCaptureInFlight = false;
  private sharpEchoSuppressed = 0;
  private lastMouseX?: number;
  private lastMouseY?: number;
  private frameTimer?: ReturnType<typeof setTimeout>;
  private sharpFrameTimer?: ReturnType<typeof setTimeout>;
  private leaseTimer: ReturnType<typeof setInterval>;

  constructor(
    page: Page,
    browserId: string,
    origin: string,
    record: (kind: string, data: unknown) => void,
    navigationMode: BrowserNavigationMode = 'service',
    networkFailure?: () => string | { code?: string; message?: string } | null | undefined,
    native?: NativeBrowserControl,
    onNewWindow?: (request: NewWindowRequest) => unknown,
    displayOrigin?: string,
    options?: { preferLossless?: boolean },
  ) {
    this.preferLossless = options?.preferLossless ?? navigationMode === 'public_web';
    this.page = page;
    this.browserId = browserId;
    this.origin = origin;
    this.displayOrigin = displayOrigin;
    this.navigationMode = navigationMode;
    this.networkFailure = networkFailure;
    this.onNewWindow = onNewWindow;
    this.record = record;
    this.native = native;
    if (native) {
      this.nativeViewport = native.state();
      this.offNative = native.subscribe((event) => this.nativeChanged(event));
      if (native.state().focused) this.nativeChanged({ kind: 'focus', state: native.state() });
    }
    page.on('framenavigated', this.navigation);
    page.on('domcontentloaded', this.documentCommitted);
    page.on('load', this.loaded);
    page.on('requestfailed', this.requestFailed);
    page.on('close', this.pageClosed);
    this.leaseTimer = setInterval(() => {
      this.expireOwner();
      if ((this.viewers.size || this.stateListeners.size) && Date.now() - this.lastTitleReadAt >= 1000) void this.refreshTitle();
    }, 500);
    this.leaseTimer.unref();
    void this.refreshTitle();
  }

  private nativeChanged(event: NativeBrowserChange) {
    if (this.closed) return;
    if (event.kind === 'title') {
      this.title = event.title.slice(0, 500);
      this.emitState();
      return;
    }
    if (event.kind === 'request.blocked') {
      this.record('request.blocked', { origin: event.origin });
      return;
    }
    if (event.kind === 'closed') { this.pageClosed(); return; }
    if (event.kind === 'bounds') {
      const { width, height, device_scale_factor } = event.state;
      const previous = this.nativeViewport;
      this.nativeViewport = { width, height, device_scale_factor };
      if (this.emulatedViewport || (previous?.width === width && previous.height === height &&
          previous.device_scale_factor === device_scale_factor)) return;
      this.viewportEpoch++;
      this.viewportChangedAt = Date.now();
      this.latestFrame = undefined;
      this.directFrame = undefined;
      this.lastDamage = undefined;
      this.requestFrame();
      void this.restartCdpScreencast();
    } else {
      if (event.state.focused) {
        this.mode = 'owner';
        this.ownerId = 'native-user';
        this.automaticOwner = true;
      } else if (this.ownerId === 'native-user') {
        this.mode = 'agent';
        this.ownerId = null;
        this.automaticOwner = false;
      } else return;
      this.controlEpoch++;
      this.ownerExpires = 0;
      this.agentId = null;
      this.agentExpires = 0;
      this.inputs.clear();
      this.lastInput = 0;
      this.record('control.native_focus', { focused: event.state.focused, control_epoch: this.controlEpoch });
    }
    this.pageRevision++;
    this.emitState();
  }

  private isRealPage(): boolean {
    const candidate = this.page as unknown as Record<string, unknown>;
    return typeof candidate.mainFrame === 'function' && typeof candidate.goto === 'function';
  }

  private networkFailureObject(): { code?: string; message?: string } | undefined {
    const value = this.networkFailure?.();
    if (!value) return undefined;
    return typeof value === 'string' ? { message: value } : value;
  }

  private emitState() {
    if (this.closed || !this.stateListeners.size) return;
    const current = this.state();
    for (const listener of this.stateListeners) {
      try { listener(current); } catch { /* viewer cleanup handles broken streams */ }
    }
  }

  subscribeState(listener: (state: BrowserLiveState) => void): () => void {
    this.requireOpen();
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeClipboard(listener: (event: BrowserClipboardEvent) => void): () => void {
    this.requireOpen();
    this.clipboardListeners.add(listener);
    if (!this.native && this.isRealPage()) {
      void this.ensureClipboardBridge().catch(() => {});
    }
    return () => {
      this.clipboardListeners.delete(listener);
    };
  }

  private handleRemoteClipboard(payload: unknown): void {
    if (this.closed || this.native || !this.clipboardListeners.size) return;
    if (typeof payload !== 'string' || payload.length === 0) return;
    const now = Date.now();
    const ownerActive = this.ownerId !== null && now < this.ownerExpires;
    const recentGesture = now - this.lastUserGestureAt < CLIPBOARD_GESTURE_WINDOW_MS;
    if (!ownerActive && !recentGesture) return;
    const text = payload.length > MAX_CLIPBOARD_CHARS ? payload.slice(0, MAX_CLIPBOARD_CHARS) : payload;
    if (text === this.lastClipboardText && now - this.lastClipboardAt < CLIPBOARD_DEDUPE_WINDOW_MS) {
      return;
    }
    this.lastClipboardText = text;
    this.lastClipboardAt = now;
    const event: BrowserClipboardEvent = {
      type: 'clipboard',
      browser_id: this.browserId,
      text,
      sequence: ++this.clipboardSequence,
      at: new Date(now).toISOString(),
    };
    for (const listener of this.clipboardListeners) {
      try {
        listener(event);
      } catch {
        /* viewer cleanup handles broken streams */
      }
    }
  }

  private ensureClipboardBridge(): Promise<void> {
    if (this.closed || this.native || !this.isRealPage()) return Promise.resolve();
    const page = this.page as Page & {
      exposeBinding?: Page['exposeBinding'];
      addInitScript?: Page['addInitScript'];
      frames?: Page['frames'];
      context?: Page['context'];
    };
    if (typeof page.exposeBinding !== 'function' || typeof page.addInitScript !== 'function') {
      return Promise.resolve();
    }
    if (!this.clipboardBridgePromise) {
      this.clipboardBridgePromise = (async () => {
        try {
          await page.exposeBinding(CLIPBOARD_BINDING_NAME, (_source, payload: unknown) => {
            this.handleRemoteClipboard(payload);
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (!/already registered/i.test(msg)) throw error;
        }
        await page.addInitScript(BROWSER_CLIPBOARD_BRIDGE_SCRIPT);
        const context = typeof page.context === 'function' ? page.context() : null;
        if (context && typeof context.grantPermissions === 'function') {
          await context.grantPermissions(['clipboard-write']).catch(() => {});
        }
        const frames = typeof page.frames === 'function' ? page.frames() : [];
        await Promise.allSettled(
          frames.map((frame) => frame.evaluate(BROWSER_CLIPBOARD_BRIDGE_SCRIPT).catch(() => {})),
        );
      })().catch((error) => {
        this.clipboardBridgePromise = undefined;
        throw error;
      });
    }
    return this.clipboardBridgePromise;
  }

  private async readFocusedSelection(): Promise<string> {
    const frames = typeof this.page.frames === 'function' ? this.page.frames() : [];
    const readExpr = `(() => {
      try {
        let active = document.activeElement;
        while (active && active.shadowRoot && active.shadowRoot.activeElement) {
          active = active.shadowRoot.activeElement;
        }
        if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
          const start = active.selectionStart;
          const end = active.selectionEnd;
          if (typeof start === 'number' && typeof end === 'number' && end > start) {
            return String(active.value || '').slice(start, end);
          }
        }
        const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
        return sel ? sel.toString() : '';
      } catch {
        return '';
      }
    })()`;
    for (const frame of frames) {
      try {
        const text = await frame.evaluate(readExpr);
        if (typeof text === 'string' && text.length > 0) return text;
      } catch {
        /* detached or cross-origin restricted frame */
      }
    }
    return '';
  }

  setPopupNotice(notice: BrowserPopupNotice | null) {
    if (this.closed) return;
    this.popupNotice = notice;
    this.emitState();
  }

  markForwardDisconnected() {
    if (this.closed || this.forwardDisconnected) return;
    this.forwardDisconnected = true;
    this.emitState();
  }

  recentBackgroundTrigger(): boolean {
    return (
      Date.now() - this.lastMiddleClickAt < 1500 ||
      this.keys.has('Control') ||
      this.keys.has('Meta')
    );
  }

  hadRecentUserInput(): boolean {
    return Date.now() - this.lastUserGestureAt < 2500;
  }

  consumeRecentWindowOpen(url: string) {
    const now = Date.now();
    this.recentWindowOpen = this.recentWindowOpen.filter((entry) => now - entry.at < 1500);
    const index = this.recentWindowOpen.findIndex((entry) => entry.url === url);
    if (index >= 0) return this.recentWindowOpen.splice(index, 1)[0];
    return this.recentWindowOpen.shift();
  }

  async markInitialCommitted(): Promise<void> {
    if (this.closed) return;
    this.loading = false;
    this.loadPhase = 'idle';
    this.lastError = null;
    if (this.isRealPage()) {
      await this.ensureStreamObserver().catch(() => {});
    }
    await this.refreshNavigationHistory().catch(() => {});
    await this.refreshTitle().catch(() => {});
    this.emitState();
  }

  recordNavigationTimeout(targetUrl: string, message = BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE): void {
    if (this.closed) return;
    this.loading = false;
    this.loadPhase = 'error';
    this.lastError = {
      category: 'timeout',
      stage: 'navigation',
      message,
      url: sanitizeBrowserDisplayUrl(
        mapRuntimeUrlToDisplay(targetUrl, this.origin, this.displayOrigin),
      ),
      uncertain: false,
      at: new Date().toISOString(),
    };
    this.emitState();
  }

  private async ensureStreamObserver(): Promise<void> {
    if (this.streamObserverAttached || !this.isRealPage() || this.closed) return;
    this.streamObserverAttached = true;
    try {
      const cdp = await this.connection();
      await cdp.send('Page.enable');
      const tree = await cdp.send('Page.getFrameTree').catch(() => undefined);
      if (typeof tree?.frameTree?.frame?.id === 'string') {
        this.mainFrameId = tree.frameTree.frame.id;
      }
      cdp.on('Page.frameStartedLoading', (params: { frameId?: string }) => {
        if (!this.mainFrameId || params.frameId === this.mainFrameId) this.onMainFrameStartedLoading();
      });
      cdp.on('Page.frameStoppedLoading', (params: { frameId?: string }) => {
        if (!this.mainFrameId || params.frameId === this.mainFrameId) this.onMainFrameStoppedLoading();
      });
      cdp.on('Page.frameNavigated', (params: { frame?: { id?: string; parentId?: string } }) => {
        if (params.frame && !params.frame.parentId && typeof params.frame.id === 'string') {
          this.mainFrameId = params.frame.id;
          void this.refreshNavigationHistory();
        }
      });
      cdp.on('Page.navigatedWithinDocument', (params: { frameId?: string }) => {
        if (!this.mainFrameId || params.frameId === this.mainFrameId) {
          void this.refreshNavigationHistory().then(() => this.emitState());
        }
      });
      cdp.on('Page.windowOpen', (params: { url?: string; windowName?: string; windowFeatures?: string[]; userGesture?: boolean }) => {
        if (typeof params.url !== 'string') return;
        if (this.native) {
          // WebView2 denies unmanaged windows. Without a verified HTTP method
          // a popup must not be replayed as a GET in a different tab.
          void Promise.resolve(this.onNewWindow?.({ url: params.url, userGesture: !!params.userGesture,
            background: false, hasOpener: !!params.windowName && params.windowName !== '_blank',
            hasWindowFeatures: !!params.windowFeatures?.length })).catch(() => {});
          return;
        }
        this.recentWindowOpen.push({
          url: params.url,
          windowName: typeof params.windowName === 'string' ? params.windowName : '',
          windowFeatures: Array.isArray(params.windowFeatures) ? params.windowFeatures.filter((v): v is string => typeof v === 'string') : [],
          userGesture: Boolean(params.userGesture),
          at: Date.now(),
        });
        if (this.recentWindowOpen.length > 8) this.recentWindowOpen.shift();
      });
      if (!this.native) {
        await this.ensureClipboardBridge().catch(() => {});
      }
    } catch {
      this.streamObserverAttached = false;
    }
  }

  private onMainFrameStartedLoading() {
    if (this.closed) return;
    this.lastNavigationAt = Date.now();
    if (this.activeNavigationId && !this.sawFrameStartForNavId) {
      this.sawFrameStartForNavId = true;
      if (this.stoppedNavigationIds.has(this.activeNavigationId)) {
        // Late frameStartedLoading for a navigation that was already stopped out-of-band.
        return;
      }
    } else if (!this.loading) {
      this.navigationId++;
    }
    this.sawFrameStartForNavId = true;
    this.loading = true;
    this.loadPhase = 'loading';
    this.lastError = null;
    this.emitState();
  }

  private onMainFrameStoppedLoading() {
    if (this.closed) return;
    this.lastNavigationAt = Date.now();
    if (this.activeNavigationId && this.activeNavigationId === this.navigationId && !this.sawFrameStartForNavId) {
      // Late stop event belonging to a superseded navigation.
      return;
    }
    const stopped = this.stoppedNavigationIds.has(this.navigationId);
    this.loading = false;
    if (stopped) {
      this.loadPhase = 'stopped';
    } else if (this.loadPhase !== 'error') {
      this.loadPhase = 'idle';
    }
    void this.refreshNavigationHistory().finally(() => {
      void this.refreshTitle().finally(() => {
        this.requestFrame(true);
        this.emitState();
      });
    });
  }

  private refreshNavigationHistory(): Promise<void> {
    if (this.closed || !this.isRealPage()) return Promise.resolve();
    if (this.historyRefresh) return this.historyRefresh;
    const read = async () => {
      try {
        let history: { currentIndex: number; entries: Array<{ id: number; url: string }> } | null = null;
        const cdp = await this.connection();
        const raw = (await cdp.send('Page.getNavigationHistory')) as
          | { currentIndex?: number; entries?: Array<{ id: number; url: string }> }
          | undefined;
        if (raw && Number.isInteger(raw.currentIndex) && Array.isArray(raw.entries)) {
          history = { currentIndex: raw.currentIndex!, entries: raw.entries };
        }
        if (!history || this.closed) return;
        const { currentIndex, entries } = history;
        // Both native WebView2 and Playwright pages start at about:blank before
        // their initial navigation. Exclude that synthetic index-0 entry so the
        // first loaded page disables Back and never navigates back to blank.
        const floorIndex = entries.length > 0 && entries[0]?.url === 'about:blank' ? 1 : 0;
        const nextBack = currentIndex > floorIndex;
        const nextForward = currentIndex >= 0 && currentIndex < entries.length - 1;
        const changed = !this.hasHistoryState || nextBack !== this.canGoBack || nextForward !== this.canGoForward;
        this.hasHistoryState = true;
        this.canGoBack = nextBack;
        this.canGoForward = nextForward;
        if (changed) this.emitState();
      } catch {
        // Older desktop shells or detached pages fall back cleanly.
      }
    };
    this.historyRefresh = read().finally(() => {
      this.historyRefresh = undefined;
    });
    return this.historyRefresh;
  }

  private navigation = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame !== this.page.mainFrame()) return;
    this.pageRevision++;
    this.viewportEpoch++;
    this.viewportChangedAt = Date.now();
    this.lastNavigationAt = this.viewportChangedAt;
    this.lastSharpCaptureEndAt = 0;
    this.lastMouseX = undefined;
    this.lastMouseY = undefined;
    this.latestFrame = undefined;
    this.lastDamage = undefined;
    this.lastDamageMeta = undefined;
    this.directFrame = undefined;
    this.lastError = null;
    if (this.pickerActive) {
      this.pickerActive = false;
      this.pickerStrategy = undefined;
    }
    this.pickerBaseline = null;
    if (this.loadPhase === 'error') this.loadPhase = this.loading ? 'loading' : 'idle';
    this.requestFrame();
    void this.refreshTitle();
    void this.refreshNavigationHistory().finally(() => this.emitState());
  };
  private documentCommitted = () => {
    this.docEpoch++;
    // A photo-heavy document must not force the next page to stream JPEG.
    this.fullDprExceedsBudget = false;
    if (this.oversizedPng) {
      this.oversizedPng = false;
      void this.restartCdpScreencast();
    }
    this.lastNavigationAt = Date.now();
    this.onNavigationHook?.();
    this.loaded();
    this.requestFrame(true);
  };
  private loaded = () => {
    if (this.loading && !this.stoppedNavigationIds.has(this.navigationId)) {
      this.loading = false;
      if (this.loadPhase !== 'error') this.loadPhase = 'idle';
    }
    this.requestFrame(true);
    void this.refreshTitle();
    void this.refreshNavigationHistory().finally(() => this.emitState());
  };
  private requestFailed = (request: { isNavigationRequest?: () => boolean; frame?: () => unknown; failure?: () => { errorText?: string } | null; url?: () => string }) => {
    if (this.closed || !this.isRealPage()) return;
    try {
      if (!request.isNavigationRequest?.() || request.frame?.() !== this.page.mainFrame()) return;
    } catch {
      return;
    }
    const errorText = request.failure?.()?.errorText ?? '';
    if (!errorText) return;
    if (isNavigationAbortError({ message: errorText })) {
      if (this.stoppedNavigationIds.has(this.navigationId)) {
        this.loading = false;
        this.loadPhase = 'stopped';
        this.emitState();
      }
      return;
    }
    const classified = classifyBrowserFailure(
      'navigation',
      { message: errorText },
      this.networkFailureObject(),
      this.navigationMode,
    );
    this.loading = false;
    this.loadPhase = 'error';
    this.lastError = {
      category: classified.category,
      stage: 'navigation',
      message: classified.message,
      url: sanitizeBrowserDisplayUrl(request.url?.()),
      uncertain: true,
      at: new Date().toISOString(),
    };
    this.emitState();
  };
  private pageClosed = () => {
    void this.close().catch(() => {});
  };

  private refreshTitle(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.titleRefresh) return this.titleRefresh;
    this.lastTitleReadAt = Date.now();
    this.titleRefresh = this.page.title().then(title => {
      if (!this.closed) this.title = title.slice(0, 500);
    }).catch(() => {}).finally(() => { this.titleRefresh = undefined; });
    return this.titleRefresh;
  }

  setNavigationHook(hook: (() => void) | undefined) {
    this.onNavigationHook = hook;
  }

  getDocEpoch(): number {
    return this.docEpoch;
  }

  state(): BrowserLiveState {
    const nativeViewport = this.emulatedViewport ?? this.nativeViewport;
    const viewport = nativeViewport ?? this.page.viewportSize() ?? { width: 1280, height: 800 };
    const agentActive = this.mode === 'agent' && this.agentExpires > Date.now();
    return {
      browser_id: this.browserId,
      mode: this.mode,
      control_epoch: this.controlEpoch,
      owner_id: this.ownerId,
      owner_control_mode: this.ownerId ? (this.automaticOwner ? 'automatic' : 'explicit') : null,
      controller_session_id: agentActive ? this.agentId : null,
      page_revision: this.pageRevision,
      doc_epoch: this.docEpoch,
      viewport_epoch: this.viewportEpoch,
      width: viewport.width,
      height: viewport.height,
      device_scale_factor: nativeViewport?.device_scale_factor ?? this.deviceScaleFactor,
      title: this.title,
      url: this.page.url(),
      ...(this.displayOrigin
        ? { display_url: mapRuntimeUrlToDisplay(this.page.url(), this.origin, this.displayOrigin) }
        : {}),
      ...(this.forwardDisconnected ? { forward_disconnected: true } : {}),
      streaming: this.streamRunning,
      watchers: this.viewers.size,
      closed: this.closed,
      navigation_mode: this.navigationMode,
      presentation: this.native ? 'native' : 'stream',
      native_focused: this.native?.state().focused ?? false,
      ...(this.native ? { native_emulated: !!this.emulatedViewport } : {}),
      can_go_back: this.canGoBack,
      can_go_forward: this.canGoForward,
      loading: this.loading,
      load_phase: this.loadPhase,
      navigation_id: this.navigationId || 1,
      last_error: this.lastError,
      popup_notice: this.popupNotice,
      picker: {
        active: this.pickerActive,
        ...(this.pickerStrategy ? { strategy: this.pickerStrategy } : {}),
        page_revision: this.pickerPageRevision,
        viewport_epoch: this.pickerViewportEpoch,
        picked: this.pickerPicked,
      },
      capabilities: {
        stop: true,
        navigation_state: this.hasHistoryState || this.isRealPage(),
        element_picker: this.isRealPage(),
      },
      owner_lease_expires_at: this.ownerId && this.ownerExpires ? new Date(this.ownerExpires).toISOString() : null,
      agent_lease_expires_at: agentActive ? new Date(this.agentExpires).toISOString() : null,
    };
  }

  private currentDisplayUrl(): string {
    const raw = this.page.url();
    return this.displayOrigin ? mapRuntimeUrlToDisplay(raw, this.origin, this.displayOrigin) : raw;
  }

  private buildPickedMeta(pageRevision: number, viewportEpoch: number) {
    const current = this.state();
    return {
      browser_id: this.browserId,
      page_revision: pageRevision,
      viewport_epoch: viewportEpoch,
      viewport: {
        width: current.width,
        height: current.height,
        device_scale_factor: current.device_scale_factor,
      },
      display_url: this.currentDisplayUrl(),
      page_title: current.title,
    };
  }

  prepareNativeNavIntentProbe(): Promise<void> {
    return Promise.resolve();
  }

  private async runCdp(method: string, params: Record<string, unknown> = {}, _lane: 'system' | 'owner' = 'owner'): Promise<any> {
    const cdp = await this.connection();
    return (cdp as unknown as { send(m: string, p?: Record<string, unknown>): Promise<any> }).send(method, params);
  }

  private async readCssVisualViewport(): Promise<{
    pageX: number;
    pageY: number;
    clientWidth: number;
    clientHeight: number;
  }> {
    const fallback = this.state();
    try {
      const metrics = await this.runCdp('Page.getLayoutMetrics', {}, 'system');
      const vv =
        metrics?.cssVisualViewport ??
        metrics?.cssLayoutViewport ??
        metrics?.visualViewport ??
        metrics?.layoutViewport;
      const pageX = Number(vv?.pageX);
      const pageY = Number(vv?.pageY);
      const clientWidth = Number(vv?.clientWidth);
      const clientHeight = Number(vv?.clientHeight);
      return {
        pageX: Number.isFinite(pageX) ? pageX : 0,
        pageY: Number.isFinite(pageY) ? pageY : 0,
        clientWidth: Number.isFinite(clientWidth) && clientWidth > 0 ? clientWidth : fallback.width,
        clientHeight: Number.isFinite(clientHeight) && clientHeight > 0 ? clientHeight : fallback.height,
      };
    } catch {
      return {
        pageX: 0,
        pageY: 0,
        clientWidth: fallback.width,
        clientHeight: fallback.height,
      };
    }
  }

  private recordPickBaseline(
    picked: PickedElement | null,
    raw: unknown,
    pageRevision: number,
    viewportEpoch: number,
    fallbackScroll?: { pageX: number; pageY: number },
  ) {
    if (!picked) {
      this.pickerBaseline = null;
      return;
    }
    const rawBase = extractRawPickBaseline(raw);
    this.pickerBaseline = {
      pageRevision,
      viewportEpoch,
      pageX: rawBase.pageX ?? fallbackScroll?.pageX ?? 0,
      pageY: rawBase.pageY ?? fallbackScroll?.pageY ?? 0,
      rect: { ...picked.rect },
      selector: picked.selector,
      crossOriginFrame: picked.cross_origin_frame,
      inTopDocument: rawBase.inTopDocument,
    };
  }

  async startPicker(): Promise<BrowserLiveState> {
    this.requireOpen();
    await this.cancelPicker().catch(() => {});
    this.pickerPicked = null;
    this.pickerBaseline = null;
    this.pickerPageRevision = this.pageRevision;
    this.pickerViewportEpoch = this.viewportEpoch;
    this.pickerActive = true;
    this.pickerStrategy = 'stream';
    if (
      !this.latestFrame ||
      this.latestFrame.page_revision < this.pageRevision ||
      this.latestFrame.viewport_epoch < this.viewportEpoch
    ) {
      this.requestFrame(true);
    }
    this.emitState();
    return this.state();
  }

  async cancelPicker(): Promise<BrowserLiveState> {
    this.requireOpen();
    this.pickerActive = false;
    this.pickerStrategy = undefined;
    this.pickerBaseline = null;
    this.emitState();
    return this.state();
  }

  async hoverElementAt(
    x: number,
    y: number,
    pageRevision: number,
    viewportEpoch: number,
  ): Promise<{ hit: PickedElement | null; page_changed: boolean; state: BrowserLiveState }> {
    this.requireOpen();
    if (pageRevision !== this.pageRevision || viewportEpoch !== this.viewportEpoch) {
      return { hit: null, page_changed: true, state: this.state() };
    }
    const expr = buildElementAtPointExpression(x, y);
    try {
      const result = await this.runCdp('Runtime.evaluate', { expression: expr, returnByValue: true }, 'system');
      if (pageRevision !== this.pageRevision || viewportEpoch !== this.viewportEpoch) {
        return { hit: null, page_changed: true, state: this.state() };
      }
      const hit = sanitizeRawElementDescriptor(
        result?.result?.value,
        this.buildPickedMeta(pageRevision, viewportEpoch),
      );
      return { hit, page_changed: false, state: this.state() };
    } catch {
      return { hit: null, page_changed: false, state: this.state() };
    }
  }

  async pickElementAt(
    x: number,
    y: number,
    pageRevision: number,
    viewportEpoch: number,
  ): Promise<{ picked: PickedElement | null; state: BrowserLiveState }> {
    this.requireOpen();
    if (pageRevision !== this.pageRevision || viewportEpoch !== this.viewportEpoch) {
      fail('BROWSER_PICK_STALE', '页面内容或视口已变化，请重新选取元素。');
    }
    const expr = buildElementAtPointExpression(x, y);
    const result = await this.runCdp('Runtime.evaluate', { expression: expr, returnByValue: true }, 'owner');
    if (pageRevision !== this.pageRevision || viewportEpoch !== this.viewportEpoch) {
      fail('BROWSER_PICK_STALE', '页面内容或视口已变化，请重新选取元素。');
    }
    const rawValue = result?.result?.value;
    const picked = sanitizeRawElementDescriptor(
      rawValue,
      this.buildPickedMeta(pageRevision, viewportEpoch),
    );
    this.pickerActive = false;
    this.pickerStrategy = undefined;
    this.pickerPicked = picked;
    this.pickerPageRevision = pageRevision;
    this.pickerViewportEpoch = viewportEpoch;
    this.recordPickBaseline(picked, rawValue, pageRevision, viewportEpoch);
    this.emitState();
    return { picked, state: this.state() };
  }

  async captureElementScreenshot(
    rect: PickedElementRect,
    pageRevision: number,
    viewportEpoch: number,
  ): Promise<Buffer> {
    this.requireOpen();
    if (pageRevision !== this.pageRevision || viewportEpoch !== this.viewportEpoch) {
      fail('BROWSER_PICK_STALE', '页面或视口在截图前已变化，请重新选取元素。');
    }
    return this.serializeCapture(async () => {
      this.requireOpen();
      if (pageRevision !== this.pageRevision || viewportEpoch !== this.viewportEpoch) {
        fail('BROWSER_PICK_STALE', '页面或视口在截图前已变化，请重新选取元素。');
      }
      const viewport = this.state();
      const layout = await this.readCssVisualViewport();
      const baseline = this.pickerBaseline;
      const matchesBaseline =
        baseline !== null &&
        baseline.pageRevision === pageRevision &&
        baseline.viewportEpoch === viewportEpoch &&
        Math.abs(baseline.rect.x - rect.x) <= 2 &&
        Math.abs(baseline.rect.y - rect.y) <= 2 &&
        Math.abs(baseline.rect.width - rect.width) <= 2 &&
        Math.abs(baseline.rect.height - rect.height) <= 2;
      if (matchesBaseline) {
        if (Math.abs(layout.pageX - baseline.pageX) > 2 || Math.abs(layout.pageY - baseline.pageY) > 2) {
          fail('BROWSER_PICK_STALE', '页面在截图前已发生滚动，请重新选取元素。');
        }
        if (baseline.inTopDocument && baseline.selector && !baseline.crossOriginFrame) {
          const checkExpr = `(() => {
            try {
              const all = document.querySelectorAll(${JSON.stringify(baseline.selector)});
              if (all.length !== 1) return { missing: true };
              const r = all[0].getBoundingClientRect();
              const x = Math.max(0, Math.round(r.left * 100) / 100);
              const y = Math.max(0, Math.round(r.top * 100) / 100);
              const right = Math.min(window.innerWidth || r.right, r.right);
              const bottom = Math.min(window.innerHeight || r.bottom, r.bottom);
              return { x, y, width: Math.max(0, Math.round((right - x) * 100) / 100), height: Math.max(0, Math.round((bottom - y) * 100) / 100) };
            } catch {
              return null;
            }
          })()`;
          const liveCheck = await this.runCdp('Runtime.evaluate', { expression: checkExpr, returnByValue: true }, 'owner').catch(() => null);
          const liveRect = liveCheck?.result?.value as { missing?: boolean; x?: number; y?: number; width?: number; height?: number } | null | undefined;
          if (
            liveRect &&
            (liveRect.missing ||
              (typeof liveRect.x === 'number' &&
                typeof liveRect.y === 'number' &&
                typeof liveRect.width === 'number' &&
                typeof liveRect.height === 'number' &&
                (Math.abs(liveRect.x - rect.x) > 4 ||
                  Math.abs(liveRect.y - rect.y) > 4 ||
                  Math.abs(liveRect.width - rect.width) > 4 ||
                  Math.abs(liveRect.height - rect.height) > 4)))
          ) {
            fail('BROWSER_PICK_STALE', '目标元素位置在截图前已发生变化，请重新选取元素。');
          }
        }
      }
      const viewportClip = computeClippedElementRect(rect, layout.clientWidth, layout.clientHeight, 16);
      if (!viewportClip) {
        fail('INVALID_REQUEST', '选中元素在当前视口内不可见，无法截取局部截图。');
      }
      const docClip = toDocumentScreenshotClip(viewportClip, layout.pageX, layout.pageY);
      const connection = await this.connection();
      const captureAtScale = async (scale: number) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const pending = connection.send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
          clip: { x: docClip.x, y: docClip.y, width: docClip.width, height: docClip.height, scale },
        });
        try {
          const reply = await Promise.race([
            pending,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('Element screenshot capture timed out.')), 10000);
              timer.unref();
            }),
          ]);
          return Buffer.from(reply.data, 'base64');
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      const preferredScale = Math.min(Math.max(1, viewport.device_scale_factor || 1), 2);
      let bytes = await captureAtScale(preferredScale);
      if (bytes.length > 4 * 1024 * 1024 && preferredScale > 1) {
        bytes = await captureAtScale(1);
      }
      if (pageRevision !== this.pageRevision || viewportEpoch !== this.viewportEpoch) {
        fail('BROWSER_PICK_STALE', '页面在截图过程中已发生变化，请重新选取元素。');
      }
      return bytes;
    });
  }

  /** Interrupts an active navigation out-of-band without queuing behind the pending goto. */
  async stopNavigation(_ownerId?: string, navigationId?: number): Promise<BrowserLiveState> {
    this.requireOpen();
    const currentId = this.navigationId || 1;
    if (navigationId !== undefined && navigationId !== currentId) {
      return this.state();
    }
    this.stoppedNavigationIds.add(currentId);
    if (this.activeNavigationId) this.stoppedNavigationIds.add(this.activeNavigationId);
    while (this.stoppedNavigationIds.size > 64) {
      this.stoppedNavigationIds.delete(this.stoppedNavigationIds.values().next().value!);
    }
    this.loading = false;
    this.loadPhase = 'stopped';
    this.lastError = null;
    this.pageRevision++;
    const abort = this.activeNavigationAbort;
    this.activeNavigationAbort = undefined;
    abort?.();
    this.emitState();
    try {
      if (this.isRealPage()) {
        const cdp = await this.connection();
        await cdp.send('Page.stopLoading');
      } else {
        const customStop = (this.page as unknown as { stopLoading?: () => Promise<void> }).stopLoading;
        if (typeof customStop === 'function') await customStop();
      }
    } catch {
      // Page may have already stopped or settled.
    }
    await this.refreshNavigationHistory().catch(() => {});
    this.requestFrame(true);
    this.emitState();
    return this.state();
  }

  private requireOpen() {
    if (this.closed || this.page.isClosed()) fail('BROWSER_CLOSED', 'This browser page is closed.');
  }

  private enqueue<T>(work: () => Promise<T>, priority = false): Promise<T> {
    this.requireOpen();
    if (!priority && this.queued >= MAX_QUEUE) fail('BUSY', 'Browser input queue is full.');
    this.queued++;
    const result = this.tail.then(async () => {
      this.requireOpen();
      return work();
    });
    this.tail = result
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        this.queued--;
      });
    return result;
  }

  /** Optional read lease covers Agent's observe-think-act interval. */
  observe(actor?: BrowserActor) {
    this.requireOpen();
    if (!actor) return;
    if (this.mode !== 'agent') return;
    if (this.agentId && this.agentId !== actor.session_id && this.agentExpires > Date.now())
      fail(
        'BROWSER_BUSY',
        'Another Agent currently controls this page. Read again after its lease ends.',
      );
    this.agentId = actor.session_id;
    this.agentExpires = Date.now() + AGENT_LEASE_MS;
  }

  /** Releases only this execution's observation lease, after its in-flight work. */
  async releaseAgent(sessionId: string): Promise<BrowserLiveState> {
    id.parse(sessionId);
    this.requireOpen();
    if (this.mode !== 'agent' || this.agentId !== sessionId) return this.state();
    return this.enqueue(async () => {
      if (this.mode === 'agent' && this.agentId === sessionId) {
        this.agentId = null;
        this.agentExpires = 0;
        this.record('control.agent_released', { session_id: sessionId });
      }
      return this.state();
    }, true);
  }

  private assertAgent(actor: BrowserActor | undefined, epoch: number) {
    if (this.native?.state().focused || this.mode !== 'agent' || epoch !== this.controlEpoch)
      fail(
        'BROWSER_OWNER_CONTROLLED',
        this.automaticOwner
          ? 'The user is interacting with this page. Wait briefly, then read the current page before acting.'
          : 'The user has taken control of this page. Wait until control is returned.',
      );
    if (actor?.expected_revision !== undefined && actor.expected_revision !== this.pageRevision)
      fail(
        'BROWSER_PAGE_CHANGED',
        'The page changed since it was observed. Read the current page before acting.',
      );
    if (actor) this.observe(actor);
  }

  assertAgentControl(actor: BrowserActor | undefined, expectedEpoch?: number): number {
    this.requireOpen();
    const epoch = expectedEpoch ?? this.controlEpoch;
    this.assertAgent(actor, epoch);
    try {
      actor?.before_action?.();
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
    return epoch;
  }

  async runUrgentAction<T>(actor: BrowserActor | undefined, work: () => Promise<T>): Promise<T> {
    const epoch = this.assertAgentControl(actor);
    const release = actor && this.native ? await this.native.beginAgent(true) : undefined;
    try {
      if (release) this.assertAgentControl(actor, epoch);
      this.pageRevision++;
      this.lastMouseX = undefined;
      this.lastMouseY = undefined;
      this.interacting();
      return await work();
    } finally {
      release?.();
      if (actor && this.mode === 'agent') this.agentExpires = Date.now() + AGENT_LEASE_MS;
      void this.refreshTitle();
      this.requestFrame(true);
    }
  }

  async runAction<T>(actor: BrowserActor | undefined, work: (controlEpoch: number) => Promise<T>): Promise<T> {
    const epoch = this.controlEpoch;
    this.requireOpen();
    this.assertAgent(actor, epoch);
    return this.enqueue(async () => {
      this.assertAgent(actor, epoch);
      let release: (() => void) | undefined;
      try {
        actor?.before_action?.();
        if (this.native) {
          release = actor ? await this.native.beginAgent() : this.native.beginOwner();
          this.assertAgentControl(actor, epoch);
        }
      } catch (error) { release?.(); markRequestRejected(error); throw error; }
      try {
        this.pageRevision++;
        this.lastMouseX = undefined;
        this.lastMouseY = undefined;
        this.interacting();
        return await work(epoch);
      } finally {
        release?.();
        if (actor && this.mode === 'agent') this.agentExpires = Date.now() + AGENT_LEASE_MS;
        // Never block action completion on page.title(), which Chromium pauses while
        // a JS modal dialog (alert/confirm/prompt) is open.
        void this.refreshTitle();
        this.requestFrame(true);
      }
    });
  }

  async takeControl(ownerId: string, automatic = false): Promise<BrowserLiveState> {
    id.parse(ownerId);
    this.requireOpen();
    if (this.mode === 'owner' && this.ownerId === ownerId && this.ownerExpires > Date.now()) {
      this.automaticOwner = automatic;
      this.renewOwner();
      return this.state();
    }
    const epoch = ++this.controlEpoch;
    this.mode = 'taking_over';
    this.ownerId = ownerId;
    this.automaticOwner = automatic;
    // A takeover must finish the in-flight action before its idle clock starts.
    this.ownerExpires = Date.now() + OWNER_LEASE_MS;
    this.agentId = null;
    this.agentExpires = 0;
    this.inputs.clear();
    this.lastInput = 0;
    this.record('control.taking_over', { control_epoch: epoch });
    return this.enqueue(async () => {
      if (epoch !== this.controlEpoch || ownerId !== this.ownerId)
        fail('BROWSER_CONTROL_CHANGED', 'A newer control request replaced this request.');
      await this.releaseHeld();
      this.mode = 'owner';
      this.renewOwner();
      this.record('control.owner', { control_epoch: epoch, automatic });
      return this.state();
    }, true);
  }

  private assertOwner(ownerId: string, epoch: number) {
    if (
      this.mode !== 'owner' ||
      this.ownerId !== ownerId ||
      this.controlEpoch !== epoch ||
      this.ownerExpires <= Date.now()
    )
      fail(
        'BROWSER_CONTROL_CHANGED',
        'Browser control has expired or belongs to another viewer. Take control again.',
      );
  }

  private renewOwner() {
    const holding = this.keys.size > 0 || this.buttons.size > 0;
    this.ownerExpires = Date.now() + (this.automaticOwner && !holding
      ? AUTOMATIC_OWNER_IDLE_MS : OWNER_LEASE_MS);
  }

  async returnControl(ownerId: string, epoch: number): Promise<BrowserLiveState> {
    this.requireOpen();
    this.assertOwner(ownerId, epoch);
    const nextEpoch = ++this.controlEpoch;
    this.mode = 'taking_over';
    return this.enqueue(async () => {
      if (nextEpoch !== this.controlEpoch || this.ownerId !== ownerId)
        fail('BROWSER_CONTROL_CHANGED', 'A newer control request replaced this request.');
      await this.releaseHeld();
      this.ownerId = null;
      this.automaticOwner = false;
      this.ownerExpires = 0;
      this.agentId = null;
      this.agentExpires = 0;
      this.mode = 'agent';
      this.inputs.clear();
      this.lastInput = 0;
      this.record('control.agent', { control_epoch: nextEpoch });
      return this.state();
    }, true);
  }

  /** Automatic interaction ends on disconnect; legacy explicit control stays paused. */
  async disconnectOwner(ownerId: string): Promise<BrowserLiveState> {
    if (this.closed) return this.state();
    if (this.ownerId !== ownerId) return this.state();
    const epoch = ++this.controlEpoch;
    const automatic = this.automaticOwner;
    this.mode = 'taking_over';
    this.ownerId = null;
    this.ownerExpires = 0;
    this.automaticOwner = false;
    this.inputs.clear();
    this.lastInput = 0;
    return this.enqueue(async () => {
      await this.releaseHeld();
      if (epoch === this.controlEpoch) this.mode = automatic ? 'agent' : 'owner';
      this.record('control.disconnected', { control_epoch: epoch, automatic });
      return this.state();
    }, true);
  }

  private expireOwner() {
    if (this.ownerId === 'native-user' && this.native?.state().focused) return;
    if (this.closed || this.mode !== 'owner' || !this.ownerId || Date.now() < this.ownerExpires) return;
    // Do not let an idle timer invalidate accepted input that is still in flight.
    if (this.automaticOwner && this.queued > 0) return;
    void this.disconnectOwner(this.ownerId).catch(() => {});
  }

  input(value: BrowserOwnerInput): Promise<BrowserLiveState> {
    const p = browserOwnerInputSchema.parse(value);
    this.requireOpen();
    this.assertOwner(p.owner_id, p.control_epoch);
    const digest = createHash('sha256').update(JSON.stringify(p)).digest('hex');
    const previous = this.inputs.get(p.sequence);
    if (previous) {
      if (previous.hash !== digest)
        fail('VERSION_CONFLICT', 'An input sequence cannot be reused with different content.');
      return previous.promise;
    }
    if (p.sequence <= this.lastInput)
      fail(
        'BROWSER_INPUT_STALE',
        'This input sequence has already passed. Input is never replayed automatically.',
      );
    // Accepted gestures wait behind the current atomic page action, not an idle deadline.
    this.ownerExpires = Date.now() + OWNER_LEASE_MS;
    const promise = this.enqueue(async () => {
      this.assertOwner(p.owner_id, p.control_epoch);
      const release = ['up', 'key_up', 'release'].includes(p.input.type);
      if (!release && p.viewport_epoch !== this.viewportEpoch)
        fail(
          'BROWSER_VIEWPORT_CHANGED',
          'The page or viewport changed. Wait for the current frame before sending input.',
        );
      this.ownerExpires = Date.now() + OWNER_LEASE_MS;
      this.interacting();
      const finishOwner = this.native?.beginOwner();
      try { await this.executeInput(p); } finally { finishOwner?.(); }
      this.lastInputDoneAt = Date.now();
      this.renewOwner();
      if (p.input.type !== 'release' && p.input.type !== 'move') this.pageRevision++;
      if (p.input.type === 'navigate' || p.input.type === 'history') {
        if (this.stoppedNavigationIds.has(this.navigationId)) {
          void this.refreshTitle();
        } else {
          await this.refreshTitle();
        }
      } else if (Date.now() - this.lastTitleReadAt >= 1000) {
        void this.refreshTitle();
      }
      if (!this.cdpScreencastSession) {
        this.requestFrame(true);
      } else if (
        p.input.type === 'navigate' ||
        p.input.type === 'history' ||
        p.input.type === 'resize'
      ) {
        this.requestFrame(true);
      } else if (p.input.type !== 'move') {
        this.requestFrame(false);
      }
      return this.state();
    });
    this.lastInput = p.sequence;
    this.inputs.set(p.sequence, { hash: digest, promise });
    while (this.inputs.size > 128) this.inputs.delete(this.inputs.keys().next().value!);
    return promise;
  }

  /** Owner display sizing is independent of input ownership. It cannot interrupt a gesture. */
  configureViewport(value: BrowserViewport): Promise<BrowserLiveState> {
    const p = browserViewportSchema.parse(value);
    this.requireOpen();
    if (this.native) return Promise.resolve(this.state());
    const assertReady = () => {
      if (this.keys.size || this.buttons.size || this.mode === 'taking_over' ||
          (this.ownerId && this.ownerId !== p.viewer_id && this.ownerExpires > Date.now()))
        fail('BROWSER_BUSY', 'Wait for the current browser interaction before resizing the view.');
    };
    assertReady();
    return this.enqueue(async () => {
      assertReady();
      const viewport = this.page.viewportSize();
      if (viewport?.width === p.width && viewport.height === p.height &&
          this.deviceScaleFactor === p.device_scale_factor) return this.state();
      await this.applyViewport(p.width, p.height, p.device_scale_factor);
      return this.state();
    });
  }

  async setNativePreset(preset: 'fit' | 'desktop' | 'laptop' | 'tablet' | 'mobile', viewport: BrowserViewport) {
    if (!this.native) return this.configureViewport(viewport);
    if (preset !== 'fit') return this.emulate({ width: viewport.width, height: viewport.height,
      device_scale_factor: viewport.device_scale_factor, is_mobile: preset === 'mobile' });
    if (!this.emulatedViewport) return this.state();
    return this.enqueue(async () => {
      await this.serializeCapture(async () => {
        const cdp = await this.connection();
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await cdp.send('Emulation.clearDeviceMetricsOverride');
        this.emulatedViewport = undefined;
        this.isMobileEmulated = false;
        this.viewportEpoch++;
        this.pageRevision++;
        this.viewportChangedAt = Date.now();
        this.latestFrame = undefined;
        this.lastDamage = undefined;
        this.directFrame = undefined;
      });
      await this.restartCdpScreencast();
      this.requestFrame(true);
      this.emitState();
      return this.state();
    });
  }

  async emulate(input: {
    width?: number;
    height?: number;
    device_scale_factor?: number;
    is_mobile?: boolean;
    color_scheme?: 'light' | 'dark' | 'system';
  }): Promise<BrowserLiveState> {
    this.requireOpen();
    return this.enqueue(async () => {
      const current = this.state();
      const width = input.width ?? current.width;
      const height = input.height ?? current.height;
      const scale = input.device_scale_factor ?? current.device_scale_factor;
      const mobile = input.is_mobile ?? this.isMobileEmulated;
      const viewportChanged =
        (!!this.native && !this.emulatedViewport && (input.width !== undefined || input.height !== undefined)) ||
        width !== current.width ||
        height !== current.height ||
        scale !== current.device_scale_factor ||
        mobile !== this.isMobileEmulated;
      if (viewportChanged) {
        this.viewportChanging = true;
        this.viewportEpoch++;
        this.viewportChangedAt = Date.now();
        this.lastNavigationAt = this.viewportChangedAt;
        this.lastSharpCaptureEndAt = 0;
        this.lastMouseX = undefined;
        this.lastMouseY = undefined;
        this.latestFrame = undefined;
        this.lastDamage = undefined;
        this.lastDamageMeta = undefined;
        this.oversizedPng = false;
        this.fullDprExceedsBudget = false;
        this.directFrame = undefined;
        try {
          await this.serializeCapture(async () => {
            if (!this.native) await this.page.setViewportSize({ width, height });
            const connection = await this.connection();
            await connection.send('Emulation.setDeviceMetricsOverride', {
              width,
              height,
              deviceScaleFactor: scale,
              mobile,
            });
            await connection
              .send('Emulation.setTouchEmulationEnabled', {
                enabled: mobile,
                maxTouchPoints: mobile ? 5 : 1,
              })
              .catch(() => {});
            this.deviceScaleFactor = scale;
            if (this.native) this.emulatedViewport = { width, height, device_scale_factor: scale };
            this.isMobileEmulated = mobile;
            this.viewportChangedAt = Date.now();
          });
        } finally {
          this.viewportChanging = false;
        }
      }
      if (input.color_scheme !== undefined) {
        await this.page.emulateMedia({
          colorScheme: input.color_scheme === 'system' ? null : input.color_scheme,
        });
      }
      if (viewportChanged) await this.restartCdpScreencast();
      this.requestFrame(true);
      this.emitState();
      return this.state();
    });
  }

  private connection(): Promise<CDPSession> {
    this.requireOpen();
    if (!this.devtools) {
      this.devtools = this.page.context().newCDPSession(this.page).then(async (cdp) => {
        // Screenshot metrics are CDP-session specific. Without an explicit DPR the
        // first capture inherits the compositor scale even when the page reports 1x.
        const viewport = this.page.viewportSize();
        if (!this.native && viewport && this.isRealPage()) {
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            ...viewport, deviceScaleFactor: this.deviceScaleFactor, mobile: this.isMobileEmulated,
          });
        }
        return cdp;
      }).catch((error) => {
        this.devtools = undefined;
        throw error;
      });
    }
    return this.devtools;
  }

  private async applyViewport(width: number, height: number, scale: number) {
    this.viewportChanging = true;
    this.viewportEpoch++;
    this.viewportChangedAt = Date.now();
    this.lastNavigationAt = this.viewportChangedAt;
    this.lastSharpCaptureEndAt = 0;
    this.lastMouseX = undefined;
    this.lastMouseY = undefined;
    this.pageRevision++;
    this.latestFrame = undefined;
    this.lastDamage = undefined;
    this.lastDamageMeta = undefined;
    this.oversizedPng = false;
    this.fullDprExceedsBudget = false;
    this.directFrame = undefined;
    try {
      // Chromium capture temporarily applies and restores metrics. A resize must
      // not race that restoration, which would silently undo the new DPR.
      await this.serializeCapture(async () => {
        await this.page.setViewportSize({ width, height });
        this.deviceScaleFactor = 1;
        const connection = await this.connection();
        await connection.send('Emulation.setDeviceMetricsOverride', {
          width, height, deviceScaleFactor: scale, mobile: false,
        });
        this.deviceScaleFactor = scale;
        this.viewportChangedAt = Date.now();
        this.lastFrameAt = 0;
        this.lastDirectFrameAt = 0;
        if (this.streamRunning && this.cdpScreencastSession) {
          await this.startCdpScreencast(this.streamGeneration).catch(() => {});
        }
      });
    } finally {
      this.viewportChanging = false;
      this.requestFrame(true);
      this.emitState();
    }
  }

  private async raceNavigation<T>(navId: number, navPromise: Promise<T>): Promise<T | void> {
    // Prevent unhandledRejection if stopNavigation() aborts the race before Playwright settles.
    navPromise.catch(() => {});
    if (this.stoppedNavigationIds.has(navId) || this.closed) {
      return;
    }
    let abortFn: (() => void) | undefined;
    const abortPromise = new Promise<void>((resolve) => {
      abortFn = resolve;
    });
    this.activeNavigationAbort = abortFn;
    try {
      await Promise.race([navPromise, abortPromise]);
    } finally {
      if (this.activeNavigationAbort === abortFn) {
        this.activeNavigationAbort = undefined;
      }
    }
  }

  private async executeInput(p: Input) {
    const input = p.input;
    if ('x' in input) {
      const viewport = this.state();
      if (input.x > viewport.width || input.y > viewport.height)
        fail('BROWSER_VIEWPORT_CHANGED', 'Pointer coordinates are outside the current viewport.');
    }
    let resolvedNavigateUrl: string | undefined;
    if (input.type === 'navigate') {
      resolvedNavigateUrl =
        this.navigationMode === 'service' && this.displayOrigin
          ? mapDisplayUrlToRuntime(input.url, this.origin, this.displayOrigin)
          : input.url;
      this.checkUrl(resolvedNavigateUrl);
    }
    if (input.type === 'down') {
      this.lastUserGestureAt = Date.now();
      if (input.button === 'middle') this.lastMiddleClickAt = Date.now();
    } else if (
      input.type === 'up' ||
      input.type === 'key_down' ||
      input.type === 'copy' ||
      input.type === 'cut'
    ) {
      this.lastUserGestureAt = Date.now();
    }
    if (
      !this.native &&
      this.isRealPage() &&
      (input.type === 'down' || input.type === 'copy' || input.type === 'cut')
    ) {
      await this.ensureClipboardBridge().catch(() => {});
    }
    const isNavigation = input.type === 'navigate' || input.type === 'history';
    let navId = 0;
    let targetHref: string | undefined;
    if (isNavigation) {
      if (input.type === 'history' && (input.direction === 'back' || input.direction === 'forward')) {
        if (this.hasHistoryState) {
          await this.refreshNavigationHistory().catch(() => {});
          if (input.direction === 'back' && !this.canGoBack) return;
          if (input.direction === 'forward' && !this.canGoForward) return;
        }
      }
      if (this.isRealPage()) {
        await this.ensureStreamObserver().catch(() => {});
      }
      navId = ++this.navigationId;
      this.activeNavigationId = navId;
      this.sawFrameStartForNavId = false;
      this.lastNavigationAt = Date.now();
      this.loading = true;
      this.loadPhase = 'loading';
      this.lastError = null;
      this.emitState();
    }
    try {
      switch (input.type) {
        case 'move':
          await this.page.mouse.move(input.x, input.y);
          this.lastMouseX = input.x;
          this.lastMouseY = input.y;
          break;
        case 'down':
          await this.page.mouse.move(input.x, input.y);
          this.lastMouseX = input.x;
          this.lastMouseY = input.y;
          this.buttons.add(input.button);
          await this.page.mouse.down({ button: input.button });
          break;
        case 'up':
          await this.page.mouse.move(input.x, input.y);
          this.lastMouseX = input.x;
          this.lastMouseY = input.y;
          await this.page.mouse.up({ button: input.button });
          this.buttons.delete(input.button);
          break;
        case 'wheel':
          if (this.isRealPage()) {
            const cdp = await this.connection();
            await cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: input.x,
              y: input.y,
              deltaX: input.delta_x,
              deltaY: input.delta_y,
            });
            this.lastMouseX = input.x;
            this.lastMouseY = input.y;
          } else {
            if (
              this.lastMouseX === undefined ||
              this.lastMouseY === undefined ||
              Math.abs(this.lastMouseX - input.x) >= 0.5 ||
              Math.abs(this.lastMouseY - input.y) >= 0.5
            ) {
              await this.page.mouse.move(input.x, input.y);
              this.lastMouseX = input.x;
              this.lastMouseY = input.y;
            }
            await this.page.mouse.wheel(input.delta_x, input.delta_y);
          }
          break;
        case 'key_down':
          this.keys.add(input.key);
          await this.page.keyboard.down(input.key);
          break;
        case 'key_up':
          await this.page.keyboard.up(input.key);
          this.keys.delete(input.key);
          break;
        case 'text':
          await this.page.keyboard.insertText(input.text);
          break;
        case 'copy':
        case 'cut': {
          const command = input.type;
          const seqBefore = this.clipboardSequence;
          if (this.isRealPage()) {
            await this.ensureClipboardBridge().catch(() => {});
            const cdp = await this.connection();
            const key = command === 'cut' ? 'x' : 'c';
            const code = command === 'cut' ? 'KeyX' : 'KeyC';
            const vk = command === 'cut' ? 88 : 67;
            await cdp.send('Input.dispatchKeyEvent', {
              type: 'rawKeyDown',
              modifiers: 2,
              windowsVirtualKeyCode: vk,
              nativeVirtualKeyCode: vk,
              key,
              code,
              commands: [command],
            });
            await cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              modifiers: 2,
              windowsVirtualKeyCode: vk,
              nativeVirtualKeyCode: vk,
              key,
              code,
            });
            if (this.clipboardSequence === seqBefore && command === 'copy') {
              const fallback = await this.readFocusedSelection().catch(() => '');
              if (fallback) this.handleRemoteClipboard(fallback);
            }
          } else {
            await this.page.keyboard.press(command === 'cut' ? 'Control+x' : 'Control+c');
          }
          break;
        }
        case 'release':
          await this.releaseHeld();
          break;
        case 'history':
          await this.releaseHeld();
          targetHref = this.page.url();
          await this.raceNavigation(
            navId,
            input.direction === 'back'
              ? this.page.goBack({ waitUntil: 'domcontentloaded' })
              : input.direction === 'forward'
                ? this.page.goForward({ waitUntil: 'domcontentloaded' })
                : this.page.reload({ waitUntil: 'domcontentloaded' }),
          );
          break;
        case 'resize':
          if (this.native) fail('SCOPE_DENIED', 'Resize the native browser through its desktop layout.');
          await this.releaseHeld();
          await this.applyViewport(input.width, input.height, this.deviceScaleFactor);
          break;
        case 'navigate':
          await this.releaseHeld();
          targetHref = new URL(
            resolvedNavigateUrl ?? input.url,
            this.navigationMode === 'public_web' ? this.page.url() : this.origin,
          ).href;
          await this.raceNavigation(
            navId,
            this.page.goto(targetHref, {
              waitUntil: 'domcontentloaded',
            }),
          );
          break;
      }
      if (isNavigation) {
        if (this.activeNavigationId === navId) this.activeNavigationId = 0;
        const stopped = this.stoppedNavigationIds.has(navId);
        if (navId === this.navigationId) {
          this.loading = false;
          if (!stopped) {
            this.loadPhase = 'idle';
            this.lastError = null;
          } else {
            this.loadPhase = 'stopped';
          }
        }
        if (stopped) {
          void this.refreshNavigationHistory().catch(() => {});
        } else {
          await this.refreshNavigationHistory().catch(() => {});
        }
        this.emitState();
      }
    } catch (error) {
      await this.releaseHeld();
      if (isNavigation) {
        if (this.activeNavigationId === navId) this.activeNavigationId = 0;
        if (this.stoppedNavigationIds.has(navId) || (navId < this.navigationId && isNavigationAbortError(error))) {
          if (navId === this.navigationId) {
            this.loading = false;
            this.loadPhase = 'stopped';
            this.lastError = null;
          }
          await this.refreshNavigationHistory().catch(() => {});
          this.emitState();
          return;
        }
        const net = this.networkFailureObject();
        // A blocked subresource also leaves a network failure behind; a rejected document
        // fails at once instead of timing out, so a timeout alone means "still loading".
        if (isNavigationTimeoutError(error)) {
          if (navId === this.navigationId) {
            this.recordNavigationTimeout(
              targetHref ?? this.page.url(),
              BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE,
            );
          }
          throw new CrossnodeError('TIMEOUT', BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE);
        }
        const classified = classifyBrowserFailure(
          'navigation',
          error,
          net,
          this.navigationMode,
        );
        if (navId === this.navigationId) {
          this.loading = false;
          this.loadPhase = 'error';
          this.lastError = {
            category: classified.category,
            stage: 'navigation',
            message: classified.message,
            url: sanitizeBrowserDisplayUrl(
              mapRuntimeUrlToDisplay(targetHref ?? this.page.url(), this.origin, this.displayOrigin),
            ),
            uncertain: true,
            at: new Date().toISOString(),
          };
          this.emitState();
        }
        fail('BROWSER_EFFECT_UNKNOWN', classified.message);
      }
      const net = this.networkFailureObject();
      fail(
        'BROWSER_EFFECT_UNKNOWN',
        'Browser input may have taken effect. Inspect the current page before another action.'+(net?.message ? ' ' + net.message : ''),
      );
    }
  }

  private checkUrl(value: string) {
    try {
      if (this.navigationMode === 'public_web') {
        publicBrowserTarget(value, this.page.url());
      } else {
        serviceBrowserTarget(value, this.origin, false, this.origin);
      }
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
  }

  private async releaseHeld() {
    for (const key of this.keys) {
      try {
        await this.page.keyboard.up(key);
      } catch {}
    }
    for (const held of this.buttons) {
      try {
        await this.page.mouse.up({ button: held });
      } catch {}
    }
    this.keys.clear();
    this.buttons.clear();
    this.lastMouseX = undefined;
    this.lastMouseY = undefined;
  }

  async subscribe(listener: Listener): Promise<() => Promise<void>> {
    this.requireOpen();
    if (this.viewers.size >= 4) fail('BUSY', 'This page already has four live viewers.');
    const viewer: Viewer = { listener, busy: false, active: true };
    this.viewers.add(viewer);
    try {
      await this.reconcileStream();
    } catch (error) {
      viewer.active = false;
      this.viewers.delete(viewer);
      throw error;
    }
    if (this.latestFrame) this.deliver(viewer, this.latestFrame);
    return async () => {
      if (!viewer.active) return;
      viewer.active = false;
      viewer.pending = undefined;
      this.viewers.delete(viewer);
      await this.reconcileStream();
    };
  }

  private serializeScreencast<T>(work: () => Promise<T>): Promise<T> {
    const result = this.screencastTransition.catch(() => {}).then(work);
    this.screencastTransition = result.then(() => {}, () => {});
    return result;
  }

  private async stopCdpScreencastUnlocked(): Promise<void> {
    const session = this.cdpScreencastSession;
    const handler = this.cdpScreencastHandler;
    this.cdpScreencastSession = undefined;
    this.cdpScreencastHandler = undefined;
    if (session && handler) {
      session.off('Page.screencastFrame', handler);
      await session.send('Page.stopScreencast').catch(() => {});
    }
  }

  private stopCdpScreencast(): Promise<void> {
    return this.serializeScreencast(() => this.stopCdpScreencastUnlocked());
  }

  // Wheel input must not change the rasterization of the whole page. Native
  // picker/device streams still cross the bounded WebView2 JSONL pipe before
  // we can check frame size; normal native rendering never subscribes here.
  private losslessPreview() {
    return this.preferLossless && !this.native && !this.oversizedPng;
  }

  private startCdpScreencast(generation: number): Promise<void> {
    return this.serializeScreencast(async () => {
      const cdp = await this.connection();
      if (generation !== this.streamGeneration || this.closed || !this.streamRunning) return;
      await this.stopCdpScreencastUnlocked();
      const state = this.state();
      const dpr = Math.max(1, Math.min(3, state.device_scale_factor));
      const maxWidth = Math.max(1, Math.round(state.width * dpr));
      const maxHeight = Math.max(1, Math.round(state.height * dpr));
      const lossless = this.losslessPreview();
      const handler = (params: {
        data: string;
        sessionId: number;
        metadata?: {
          deviceWidth?: number;
          deviceHeight?: number;
          scrollOffsetX?: number;
          scrollOffsetY?: number;
          timestamp?: number;
        };
      }) => {
        // Immediately acknowledge every compositor frame so Chromium never stalls the screencast pipeline.
        void cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
        if (generation !== this.streamGeneration || this.closed || !this.streamRunning) return;
        // If captureFrame() already flipped this page out of lossless PNG mode while this
        // handler was active, restart immediately so CDP stops emitting oversized PNG frames.
        if (lossless && !this.losslessPreview()) {
          void this.restartCdpScreencast();
          return;
        }
        const now = Date.now();
        // While a DPR override takes effect Chromium can emit a frame for the
        // old CSS surface, even with the requested output pixel dimensions.
        if (lossless && this.viewportChanging) return;
        if (lossless && !this.isMobileEmulated &&
            (Math.abs((params.metadata?.deviceWidth ?? state.width) - state.width) > 1 ||
             Math.abs((params.metadata?.deviceHeight ?? state.height) - state.height) > 1)) {
          this.requestFrame();
          return;
        }
        const bytes = Buffer.from(params.data, 'base64');
        if (bytes.length === 0) return;
        if (bytes.length > MAX_FRAME_BYTES) {
          if (lossless && this.losslessPreview()) {
            this.oversizedPng = true;
            void this.restartCdpScreencast();
          }
          this.requestFrame();
          return;
        }
        if (this.lastDamage?.equals(bytes) && sameScreencastViewport(this.lastDamageMeta, params.metadata)) return;
        const cur = this.state();
        const incomingSize = imageDimensions(bytes, lossless ? 'image/png' : 'image/jpeg');
        // Suppress Chromium's transient below-DPR metric-restore echoes triggered by
        // Page.captureScreenshot while always passing full-DPR async paints straight through.
        // Do NOT overwrite lastDamage when suppressing so the restored frame still matches.
        const isDprSharpEcho = shouldSuppressSharpEcho({
          sharpCaptureInFlight: this.sharpCaptureInFlight,
          lastSharpCaptureStartAt: this.lastSharpCaptureStartAt,
          lastSharpCaptureEndAt: this.lastSharpCaptureEndAt,
          sharpEchoSuppressed: this.sharpEchoSuppressed,
          now,
          deviceScaleFactor: cur.device_scale_factor,
          loading: this.loading,
          hasLatestFrame: Boolean(this.latestFrame),
          hasLastDamage: this.lastDamage !== undefined,
          lastInteractionAt: this.lastInteractionAt,
          lastNavigationAt: this.lastNavigationAt,
          sameViewportMeta: sameScreencastViewport(this.lastDamageMeta, params.metadata),
          incomingWidth: incomingSize?.width,
          incomingHeight: incomingSize?.height,
          latestFrameWidth: this.latestFrame?.width,
          latestFrameHeight: this.latestFrame?.height,
          viewportWidth: cur.width,
          viewportHeight: cur.height,
        });
        if (isDprSharpEcho) {
          this.sharpEchoSuppressed++;
          return;
        }
        this.lastDamage = bytes;
        this.lastDamageMeta = params.metadata;
        const rawFrame: CompositorFrame = {
          data: bytes,
          mime: lossless ? 'image/png' : 'image/jpeg',
          timestamp: now,
          viewportWidth: cur.width,
          viewportHeight: cur.height,
        };
        if (this.directFramesAllowed() && this.queueDirectFrame(rawFrame)) {
          this.scheduleSharpFrame();
          return;
        }
        // When the initial/post-viewport captureFrame is already in flight (!latestFrame && captureBusy),
        // don't arm an immediate second back-to-back Page.captureScreenshot (which stalls active animations);
        // schedule a deferred idle sharp check instead so static paints still settle cleanly.
        if (this.captureBusy && !this.latestFrame) {
          this.scheduleSharpFrame();
          return;
        }
        this.requestFrame();
      };
      this.cdpScreencastSession = cdp;
      this.cdpScreencastHandler = handler;
      cdp.on('Page.screencastFrame', handler);
      await cdp.send('Page.startScreencast', {
        ...(lossless ? { format: 'png' as const } : { format: 'jpeg' as const, quality: this.preferLossless ? 90 : 84 }),
        maxWidth,
        maxHeight,
        everyNthFrame: 1,
      });
    });
  }

  private async restartCdpScreencast(): Promise<void> {
    if (!this.streamRunning || !this.isRealPage() || this.closed) return;
    const generation = this.streamGeneration;
    await this.startCdpScreencast(generation).catch(() => {});
  }

  /** Viewer-initiated recovery nudge when the client detects a stale viewport epoch or missed frame. */
  requestSyncFrame(): BrowserLiveState {
    this.requireOpen();
    if (this.streamRunning && !this.closed) {
      if (this.isRealPage() && !this.cdpScreencastSession) {
        void this.restartCdpScreencast();
      }
      this.requestFrame(true);
    }
    return this.state();
  }

  private reconcileStream(): Promise<void> {
    const next = this.streamTransition
      .catch(() => {})
      .then(async () => {
        const wanted = !this.closed && this.viewers.size > 0;
        if (wanted === this.streamRunning) return;
        if (!wanted) {
          this.streamRunning = false;
          this.streamGeneration++;
          this.clearFrameTimers();
          this.latestFrame = undefined;
          this.lastDamage = undefined;
          this.lastDamageMeta = undefined;
          this.directFrame = undefined;
          this.lastSharpCaptureStartAt = 0;
          this.lastSharpCaptureEndAt = 0;
          this.sharpCaptureInFlight = false;
          this.captureWanted = false;
          await this.stopCdpScreencast();
          try {
            await this.page.screencast?.stop?.();
          } catch {}
          return;
        }
        const generation = ++this.streamGeneration;
        this.streamRunning = true;
        this.oversizedPng = false;
        this.fullDprExceedsBudget = false;
        this.lastFrameAt = 0;
        try {
          if (this.isRealPage()) {
            await this.startCdpScreencast(generation);
          } else {
            await this.page.screencast.start({
              size: { width: 1600, height: 1200 },
              quality: 94,
              fps: 30,
              onFrame: (frame) => {
                if (generation !== this.streamGeneration || this.closed || !this.streamRunning)
                  return;
                if (this.lastDamage?.equals(frame.data)) return;
                this.lastDamage = frame.data.length <= MAX_FRAME_BYTES ? frame.data : undefined;
                if (this.directFramesAllowed() && this.queueDirectFrame(frame)) return;
                this.requestFrame();
              },
            });
          }
          if (!this.latestFrame && !this.directFrame) this.requestFrame();
        } catch (error) {
          this.streamRunning = false;
          this.streamGeneration++;
          this.clearFrameTimers();
          await this.stopCdpScreencast();
          throw error;
        }
      });
    this.streamTransition = next;
    return next;
  }

  private scheduleSharpFrame() {
    const state = this.state();
    if (
      !shouldScheduleSharpFrame({
        losslessPreview: this.losslessPreview(),
        oversizedPng: this.oversizedPng,
        fullDprExceedsBudget: this.fullDprExceedsBudget,
        lastFrameWidth: this.latestFrame?.width,
        lastFrameHeight: this.latestFrame?.height,
        viewportWidth: state.width,
        viewportHeight: state.height,
        deviceScaleFactor: state.device_scale_factor,
      })
    ) {
      return;
    }
    if (this.sharpFrameTimer) clearTimeout(this.sharpFrameTimer);
    this.sharpFrameTimer = setTimeout(() => {
      this.sharpFrameTimer = undefined;
      this.requestFrame(true);
    }, SHARP_FRAME_IDLE_MS + 10);
    this.sharpFrameTimer.unref();
  }

  private interacting() {
    this.lastInteractionAt = Date.now();
    this.scheduleSharpFrame();
  }

  private requestFrame(immediate = false) {
    if (this.closed || !this.streamRunning) return;
    this.captureWanted = true;
    if (immediate && this.frameTimer) {
      clearTimeout(this.frameTimer);
      this.frameTimer = undefined;
    }
    this.scheduleFrame(!immediate);
  }

  private directFramesAllowed() {
    // Lossless compositor frames can supply the first paint directly. Avoid a
    // second capture with different rasterization while the caret is blinking.
    if (this.cdpScreencastSession) return this.losslessPreview() || !!this.latestFrame;
    return !!this.latestFrame && this.state().device_scale_factor === 1 && Date.now() - this.lastInteractionAt < SHARP_FRAME_IDLE_MS;
  }

  private queueDirectFrame(raw: CompositorFrame): boolean {
    const state = this.state();
    const size = imageDimensions(raw.data, raw.mime ?? 'image/jpeg');
    const dpr = Math.min(3, Math.max(1, state.device_scale_factor));
    const minCssWidth = Math.round(state.width * 0.98);
    const minCssHeight = Math.round(state.height * 0.98);
    const maxPhysicalWidth = Math.ceil(state.width * dpr * 1.02);
    const maxPhysicalHeight = Math.ceil(state.height * dpr * 1.02);
    const aspectMismatch =
      !size ||
      size.width <= 0 ||
      size.height <= 0 ||
      state.height <= 0 ||
      Math.abs(size.width / size.height - state.width / state.height) > 0.025;
    if (
      this.viewportChanging ||
      raw.timestamp < this.viewportChangedAt ||
      raw.data.length > MAX_FRAME_BYTES ||
      raw.viewportWidth !== state.width ||
      raw.viewportHeight !== state.height ||
      !size ||
      aspectMismatch ||
      size.width < minCssWidth ||
      size.height < minCssHeight ||
      size.width > maxPhysicalWidth ||
      size.height > maxPhysicalHeight
    ) {
      return false;
    }
    this.directFrame = { raw, state, size };
    this.captureWanted = false;
    if (this.frameTimer) { clearTimeout(this.frameTimer); this.frameTimer = undefined; }
    if (this.directFrameTimer) return true;
    this.directFrameTimer = setTimeout(() => {
      this.directFrameTimer = undefined;
      const pending = this.directFrame;
      this.directFrame = undefined;
      if (!pending || this.closed || !this.streamRunning || this.viewportChanging ||
          pending.state.viewport_epoch !== this.viewportEpoch || !this.directFramesAllowed()) return;
      const current = this.state();
      const pageRevision =
        pending.raw.timestamp >= this.lastInteractionAt
          ? current.page_revision
          : pending.state.page_revision;
      const frame: BrowserLiveFrame = {
        type: 'frame', browser_id: this.browserId, sequence: ++this.frameSequence,
        data: pending.raw.data, mime_type: pending.raw.mime ?? 'image/jpeg',
        quality: pending.raw.mime === 'image/png' ? 'lossless' : 'compressed',
        width: pending.size.width, height: pending.size.height,
        viewport_width: current.width, viewport_height: current.height,
        viewport_epoch: current.viewport_epoch, page_revision: pageRevision,
        at: new Date().toISOString(), state: current,
      };
      this.lastDirectFrameAt = Date.now();
      this.lastFrameAt = this.lastDirectFrameAt;
      this.latestFrame = frame;
      for (const viewer of this.viewers) this.deliver(viewer, frame);
    }, Math.max(0, DIRECT_FRAME_INTERVAL - (Date.now() - this.lastDirectFrameAt)));
    this.directFrameTimer.unref();
    return true;
  }

  private scheduleFrame(deferForDirect = false) {
    if (this.frameTimer || this.captureBusy || this.viewportChanging || !this.streamRunning ||
        !this.captureWanted || this.closed) return;
    // Wait briefly for a compositor frame instead of encoding the same
    // interaction twice. A no-damage input still gets a bounded fallback frame.
    const directAllowed = this.directFramesAllowed();
    const interval = directAllowed ? DIRECT_FRAME_FALLBACK_MS : FRAME_INTERVAL;
    const delay = directAllowed && this.losslessPreview() && !this.latestFrame
      ? PREVIEW_FIRST_PAINT_FALLBACK_MS
      : deferForDirect && directAllowed
        ? DIRECT_FRAME_FALLBACK_MS
        : Math.max(0, interval - (Date.now() - this.lastFrameAt));
    this.frameTimer = setTimeout(() => {
      this.frameTimer = undefined;
      if (!this.captureWanted || !this.streamRunning || this.closed) return;
      this.captureWanted = false;
      this.captureBusy = true;
      const generation = this.streamGeneration;
      this.lastFrameAt = Date.now();
      void this.captureFrame(generation).catch(() => {
        // A navigation can invalidate a capture. Retry the current page, not an old frame.
        if (!this.closed && generation === this.streamGeneration) this.captureWanted = true;
      }).finally(() => {
        this.captureBusy = false;
        this.scheduleFrame();
      });
    }, delay);
    this.frameTimer.unref();
  }

  /** Only one screenshot encoder may be in flight, including Agent snapshots. */
  private serializeCapture<T>(work: () => Promise<T>): Promise<T> {
    const result = this.captureTail.then(work);
    this.captureTail = result.then(() => {}, () => {});
    return result;
  }

  private async captureImage(format: 'png' | 'jpeg', cssPixels: boolean, quality = 94): Promise<Buffer> {
    const connection = await this.connection();
    const viewport = this.state();
    // CDP `Page.captureScreenshot` interprets `clip.x`/`clip.y` in document (page) coordinates.
    // Omitting `clip` captures the current scrolled visual viewport at device pixels without shifting
    // scrolled pages back toward y=0; only downscaled CSS-pixel captures need a scroll-aligned `clip`.
    const needsDownscale = cssPixels && viewport.device_scale_factor > 1;
    const layout = needsDownscale ? await this.readCssVisualViewport() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = connection.send('Page.captureScreenshot', {
      format,
      ...(format === 'jpeg' ? { quality } : {}),
      fromSurface: true,
      captureBeyondViewport: false,
      ...(needsDownscale && layout
        ? {
            clip: {
              x: layout.pageX,
              y: layout.pageY,
              width: viewport.width,
              height: viewport.height,
              scale: 1 / viewport.device_scale_factor,
            },
          }
        : {}),
    });
    try {
      const result = await Promise.race([pending, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          this.devtools = undefined;
          this.streamObserverAttached = false;
          if (this.cdpScreencastSession === connection) {
            this.cdpScreencastSession = undefined;
            this.cdpScreencastHandler = undefined;
          }
          void connection.detach().catch(() => {});
          if (this.streamRunning && !this.closed && this.isRealPage()) {
            void this.ensureStreamObserver().catch(() => {});
            void this.restartCdpScreencast().catch(() => {});
          }
          reject(new Error('Browser frame capture timed out.'));
        }, 10000);
        timer.unref();
      })]);
      return Buffer.from(result.data, 'base64');
    } finally { if (timer) clearTimeout(timer); }
  }

  /** CSS-sized Agent evidence does not alter the Owner's HiDPI rendering metrics. */
  screenshot(): Promise<Buffer> {
    this.requireOpen();
    return this.serializeCapture(() => this.captureImage('png', true));
  }

  private async captureFrame(generation: number) {
    await this.serializeCapture(async () => {
      if (this.closed || this.viewportChanging || !this.streamRunning ||
          generation !== this.streamGeneration) return;
      const observed = this.state();
      const startedAt = Date.now();
      const moving = !this.losslessPreview() && Date.now() - this.lastInteractionAt < SHARP_FRAME_IDLE_MS;
      const preferJpeg = moving || this.oversizedPng;
      let mime: BrowserLiveFrame['mime_type'] = preferJpeg ? 'image/jpeg' : 'image/png';
      // Track ALL Page.captureScreenshot calls (PNG, JPEG, oversizedPng, lossless) so any
      // transient below-DPR metric-restore echo emitted afterwards is cleanly suppressed.
      this.lastSharpCaptureStartAt = startedAt;
      this.lastSharpCaptureEndAt = 0;
      this.sharpCaptureInFlight = true;
      this.sharpEchoSuppressed = 0;
      let usedCssFallback = false;
      let flippedOversizedPng = false;
      let data: Buffer;
      try {
        data = await this.captureImage(preferJpeg ? 'jpeg' : 'png', false, FULL_DPR_JPEG_QUALITIES[0]);
        // Photo/video-heavy Retina views can exceed the transport budget. Step down full-DPR
        // JPEG quality before ever falling back to 1x CSS pixels so sharpness never ping-pongs.
        if (mime === 'image/png' && data.length > MAX_FRAME_BYTES) {
          if (!this.oversizedPng) {
            this.oversizedPng = true;
            flippedOversizedPng = true;
          }
          data = await this.captureImage('jpeg', false, FULL_DPR_JPEG_QUALITIES[0]);
          mime = 'image/jpeg';
        }
        for (const quality of FULL_DPR_JPEG_QUALITIES.slice(1)) {
          if (data.length <= MAX_FRAME_BYTES) break;
          data = await this.captureImage('jpeg', false, quality);
          mime = 'image/jpeg';
        }
        if (data.length > MAX_FRAME_BYTES) {
          usedCssFallback = true;
          data = await this.captureImage('jpeg', true, 76);
          mime = 'image/jpeg';
        }
        if (data.length > MAX_FRAME_BYTES) {
          usedCssFallback = true;
          data = await this.captureImage('jpeg', true, 60);
          mime = 'image/jpeg';
        }
      } finally {
        this.sharpCaptureInFlight = false;
      }
      if (flippedOversizedPng && this.streamRunning && !this.closed && this.isRealPage()) {
        void this.restartCdpScreencast();
      }
      if (this.closed || generation !== this.streamGeneration || !this.streamRunning) return;
      if (this.lastDirectFrameAt >= startedAt) {
        if (!this.sharpFrameTimer) this.scheduleSharpFrame();
        return;
      }
      const state = this.state();
      if (this.viewportChanging || observed.viewport_epoch !== state.viewport_epoch) {
        this.captureWanted = true;
        return;
      }
      if (observed.page_revision !== state.page_revision) {
        this.captureWanted = true;
      }
      if (data.length > MAX_FRAME_BYTES) return;
      const size = imageDimensions(data, mime);
      if (!size) return;
      this.fullDprExceedsBudget = usedCssFallback;
      this.lastSharpCaptureStartAt = startedAt;
      this.lastSharpCaptureEndAt = Date.now();
      const frame: BrowserLiveFrame = {
        type: 'frame', browser_id: this.browserId, sequence: ++this.frameSequence,
        data, mime_type: mime, quality: mime === 'image/png' ? 'lossless' : 'compressed',
        width: size.width, height: size.height,
        viewport_width: state.width, viewport_height: state.height,
        // Ordinary input may continue during capture. Keep the observed revision
        // conservative without starving live output until the user stops moving.
        viewport_epoch: state.viewport_epoch, page_revision: observed.page_revision,
        at: new Date().toISOString(), state,
      };
      this.latestFrame = frame;
      for (const viewer of this.viewers) this.deliver(viewer, frame);
    });
  }

  private deliver(viewer: Viewer, frame: BrowserLiveFrame) {
    if (!viewer.active) return;
    if (viewer.busy) {
      viewer.pending = frame;
      return;
    }
    viewer.busy = true;
    Promise.resolve()
      .then(() => viewer.active && viewer.listener(frame))
      .catch(() => {
        viewer.active = false;
        viewer.pending = undefined;
        this.viewers.delete(viewer);
        void this.reconcileStream().catch(() => {});
      })
      .finally(() => {
        viewer.busy = false;
        const pending = viewer.pending;
        viewer.pending = undefined;
        if (pending && viewer.active) this.deliver(viewer, pending);
      });
  }

  private clearFrameTimers() {
    if (this.frameTimer) clearTimeout(this.frameTimer);
    if (this.sharpFrameTimer) clearTimeout(this.sharpFrameTimer);
    if (this.directFrameTimer) clearTimeout(this.directFrameTimer);
    this.frameTimer = undefined;
    this.sharpFrameTimer = undefined;
    this.directFrameTimer = undefined;
    this.directFrame = undefined;
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.controlEpoch++;
    this.ownerId = null;
    this.agentId = null;
    const abort = this.activeNavigationAbort;
    this.activeNavigationAbort = undefined;
    abort?.();
    this.offNative?.();
    clearInterval(this.leaseTimer);
    this.clearFrameTimers();
    this.page.off('framenavigated', this.navigation);
    this.page.off('domcontentloaded', this.documentCommitted);
    this.page.off('load', this.loaded);
    this.page.off('requestfailed', this.requestFailed);
    this.page.off('close', this.pageClosed);
    if (this.pickerActive) {
      this.pickerActive = false;
      this.pickerStrategy = undefined;
    }
    this.stateListeners.clear();
    this.clipboardListeners.clear();
    for (const viewer of this.viewers) {
      viewer.active = false;
      viewer.pending = undefined;
    }
    this.viewers.clear();
    this.inputs.clear();
    const drain = Promise.allSettled([
      this.tail.then(() => this.releaseHeld()),
      this.reconcileStream(),
      this.devtools?.then((session) => session.detach()).catch(() => {}),
      this.captureTail,
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 2500);
      timer.unref();
    });
    this.closePromise = Promise.race([drain, deadline]).then(() => {
      if (timer) clearTimeout(timer);
    });
    return this.closePromise;
  }
}

function sameScreencastViewport(
  a?: { deviceWidth?: number; deviceHeight?: number; scrollOffsetX?: number; scrollOffsetY?: number },
  b?: { deviceWidth?: number; deviceHeight?: number; scrollOffsetX?: number; scrollOffsetY?: number },
): boolean {
  if (!a || !b) return true;
  return (
    Math.round(a.scrollOffsetX ?? 0) === Math.round(b.scrollOffsetX ?? 0) &&
    Math.round(a.scrollOffsetY ?? 0) === Math.round(b.scrollOffsetY ?? 0) &&
    Math.round(a.deviceWidth ?? 0) === Math.round(b.deviceWidth ?? 0) &&
    Math.round(a.deviceHeight ?? 0) === Math.round(b.deviceHeight ?? 0)
  );
}

function imageDimensions(bytes: Buffer, mime: BrowserLiveFrame['mime_type']): { width: number; height: number } | undefined {
  if (mime === 'image/png') {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let offset = 2;
  while (offset + 8 < bytes.length) {
    if (bytes[offset++] !== 0xff) return;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9) return;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return;
    if (
      [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
        marker,
      )
    )
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    offset += length;
  }
}
