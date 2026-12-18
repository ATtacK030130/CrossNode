import type { Browser, BrowserContext, ConnectOverCDPTransport, Page } from 'playwright-core';
import { CrossnodeError } from '../../contracts/src/index.ts';
import type { NativeDesktopEvent } from './native-desktop-transport.ts';
import { NativeDesktopTransport } from './native-desktop-transport.ts';

export interface NativeBrowserCreate {
  browser_id: string; project_id: string;
  target: { kind: 'conversation' | 'team_conversation'; id: string };
  width: number; height: number;
  navigation_mode: 'service' | 'public_web'; origin: string;
  /** Opaque slot assigned by the trusted project store, never by the web client. */
  owner_profile?: string;
  proxy?: { server: string; username?: string; password?: string };
}
export interface NativeBrowserState {
  focused: boolean; input_epoch: number;
  width: number; height: number; device_scale_factor: number; closed: boolean;
}
export type NativeBrowserChange = { kind: 'focus' | 'bounds' | 'closed'; state: NativeBrowserState }
  | { kind: 'title'; title: string }
  | { kind: 'request.blocked'; origin: string };
export interface NativeBrowserControl {
  state(): NativeBrowserState;
  subscribe(listener: (event: NativeBrowserChange) => void): () => void;
  beginAgent(dialog?: boolean): Promise<() => void>;
  beginOwner(): () => void;
}
export interface NativeBrowserSurface {
  browser: Browser; context: BrowserContext; page: Page; control: NativeBrowserControl;
  /** Advertised only after the native resource guard and per-page proxy are installed. */
  resourcePolicy?: 'native-proxy-v1';
}
type CdpMessage = { id?: number; method?: string; params?: any; sessionId?: string; result?: unknown; error?: unknown };
type Lane = { lane: 'system' | 'agent' | 'owner'; input_epoch?: number };
const systemLane: Lane = { lane: 'system' };
const networkCommand = /^(?:Network|Fetch)\./;
const proxyAuthentication = { handleAuthRequests: true, patterns: [{ urlPattern: '*', requestStage: 'Request' }] };

/** A scoped Browser/Target facade. It never exposes the native app's browser root. */
class NativePage implements NativeBrowserControl {
  private readonly bridge: NativeDesktopTransport;
  private readonly create: NativeBrowserCreate;
  private readonly targetId: string;
  private targetInfo: Record<string, any>;
  private lane: Lane = systemLane;
  private dialogLane?: Lane;
  private sequence = 0;
  private rootAttached = false;
  private detached = false;
  private closePromise?: Promise<void>;
  private current: NativeBrowserState;
  private readonly listeners = new Set<(event: NativeBrowserChange) => void>();
  private readonly pendingSessions = new Map<number, string>();
  private readonly browserAliases = new Set<string>();
  private readonly sessions = new Map<string, string | undefined>();
  private readonly parents = new Map<string, string>();
  private readonly targets = new Set<string>();
  private readonly proxyAuthAttempts = new Set<string>();
  private readonly passthroughAuthSessions = new Set<string | undefined>();
  private proxyAuthEnabled = false;
  private readonly offBridge: () => void;
  readonly transport: ConnectOverCDPTransport;
  private readonly mainSession: string;

  constructor(bridge: NativeDesktopTransport, create: NativeBrowserCreate, reply: any) {
    this.bridge = bridge; this.create = create;
    if (typeof reply?.target_id !== 'string' || !reply.target_id)
      throw new CrossnodeError('NATIVE_BROWSER_ERROR', 'Native browser did not return a target identity.');
    this.targetId = reply.target_id;
    this.targets.add(this.targetId);
    this.targetInfo = { targetId: this.targetId, type: 'page', title: '', url: 'about:blank',
      attached: true, browserContextId: 'crossnode-' + create.browser_id };
    this.mainSession = 'native-main-' + create.browser_id;
    this.sessions.set(this.mainSession, undefined);
    this.current = { focused: false, input_epoch: Number(reply.input_epoch ?? 1),
      width: create.width, height: create.height, device_scale_factor: 1, closed: false };
    this.updateBounds(reply);
    this.transport = {
      send: (message: object) => { void this.dispatch(message as CdpMessage); },
      close: () => this.disconnect('Native page transport detached.'),
    };
    this.offBridge = bridge.subscribe((event) => this.receive(event));
  }

  state() { return { ...this.current }; }
  subscribe(listener: (event: NativeBrowserChange) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed(kind: 'focus' | 'bounds' | 'closed') {
    const event = { kind, state: this.state() };
    for (const listener of this.listeners) listener(event);
  }
  private updateBounds(value: any) {
    if (Number.isFinite(value?.width) && value.width > 0) this.current.width = value.width;
    if (Number.isFinite(value?.height) && value.height > 0) this.current.height = value.height;
    if (Number.isFinite(value?.device_scale_factor) && value.device_scale_factor > 0)
      this.current.device_scale_factor = value.device_scale_factor;
  }
  async beginAgent(dialog = false): Promise<() => void> {
    const lease = await this.bridge.request('native.lease', { browser_id: this.create.browser_id });
    if (lease.focused) throw new CrossnodeError('BROWSER_OWNER_CONTROLLED', 'The user is using this browser.');
    if (!Number.isSafeInteger(lease.input_epoch))
      throw new CrossnodeError('NATIVE_BROWSER_ERROR', 'Native browser returned an invalid input epoch.');
    const lane: Lane = { lane: 'agent', input_epoch: lease.input_epoch };
    // Dialog dismissal can run while the action that opened it is still pending.
    if (dialog) {
      this.dialogLane = lane;
      return () => { if (this.dialogLane === lane) this.dialogLane = undefined; };
    }
    this.lane = lane;
    return () => { if (this.lane === lane) this.lane = systemLane; };
  }
  beginOwner(): () => void {
    const lane: Lane = { lane: 'owner' };
    this.lane = lane;
    return () => { if (this.lane === lane) this.lane = systemLane; };
  }
  private cdp(method: string, params: any = {}, nativeSession?: string) {
    // Network interception continues even while the user owns input focus.
    const lane = networkCommand.test(method) ? systemLane :
      method === 'Page.handleJavaScriptDialog' ? this.dialogLane ?? this.lane : this.lane;
    // Removing a Playwright route must not remove this page's proxy auth handler.
    if (this.proxyAuthEnabled && method === 'Fetch.disable') return this.enableProxyAuthentication(nativeSession);
    if (method === 'Fetch.enable') this.passthroughAuthSessions.delete(nativeSession);
    return this.bridge.request('native.cdp', { browser_id: this.create.browser_id, method, params,
      ...(nativeSession ? { session_id: nativeSession } : {}), ...lane });
  }
  private enableProxyAuthentication(nativeSession?: string) {
    this.passthroughAuthSessions.add(nativeSession);
    // Chromium requires a request pattern for authentication. Unlike a Playwright
    // route this does not disable HTTP cache; requests pass through unchanged.
    return this.bridge.request('native.cdp', { browser_id: this.create.browser_id,
      method: 'Fetch.enable', params: proxyAuthentication,
      ...(nativeSession ? { session_id: nativeSession } : {}), ...systemLane });
  }
  async initializeProxyAuthentication() {
    this.proxyAuthEnabled = true;
    await this.enableProxyAuthentication();
  }
  private emit(message: CdpMessage) {
    if (!this.detached) queueMicrotask(() => {
      if (this.detached) return;
      if (message.id !== undefined) this.pendingSessions.delete(message.id);
      this.transport.onmessage?.(message);
    });
  }
  private proxyAuthResponse(params: any, nativeSession?: string) {
    const cancel = { response: 'CancelAuth' };
    const proxy = this.create.proxy, challenge = params?.authChallenge;
    if (!proxy ||
        typeof params?.requestId !== 'string' || challenge?.source !== 'Proxy' ||
        typeof challenge.origin !== 'string' || String(challenge.scheme).toLowerCase() !== 'basic' ||
        typeof proxy.username !== 'string' || typeof proxy.password !== 'string') return cancel;
    try {
      const expected = new URL(proxy.server), actual = new URL(challenge.origin);
      // A website can issue a 401 using the proxy's realm. Only a CDP Proxy
      // challenge from this page's exact authenticated loopback proxy qualifies.
      if (expected.protocol !== 'http:' || expected.hostname !== '127.0.0.1' || !expected.port ||
          actual.origin !== expected.origin || actual.username || actual.password ||
          actual.pathname !== '/' || actual.search || actual.hash) return cancel;
    } catch { return cancel; }
    const key = JSON.stringify([nativeSession ?? null, params.requestId]);
    // Repeated challenges mean the credentials were rejected. Never loop or
    // grow the lifetime set without a bound; new pages have fresh credentials.
    if (this.proxyAuthAttempts.has(key) || this.proxyAuthAttempts.size >= 1024) return cancel;
    this.proxyAuthAttempts.add(key);
    return { response: 'ProvideCredentials', username: proxy.username, password: proxy.password };
  }
  private receive(event: NativeDesktopEvent) {
    if (event.event === 'disconnected') {
      this.current.closed = true; this.changed('closed');
      this.disconnect('Native desktop bridge disconnected.'); return;
    }
    if (event.browser_id !== this.create.browser_id) return;
    if (event.event === 'title' && typeof event.params.title === 'string') {
      for (const listener of this.listeners) listener({ kind: 'title', title: event.params.title });
      return;
    }
    if (event.event === 'request.blocked') {
      if (typeof event.params.origin === 'string')
        for (const listener of this.listeners) listener({ kind: 'request.blocked', origin: event.params.origin });
      return;
    }
    if (event.event === 'closed') {
      this.current.closed = true; this.changed('closed');
      this.disconnect('Native browser was closed.'); return;
    }
    if (event.event === 'focus') {
      this.current.focused = Boolean(event.params.focused);
      if (Number.isSafeInteger(event.params.input_epoch)) this.current.input_epoch = event.params.input_epoch;
      this.changed('focus'); return;
    }
    if (event.event === 'bounds') { this.updateBounds(event.params); this.changed('bounds'); return; }
    if (event.event !== 'cdp') return;
    const { method, params = {}, session_id } = event.params;
    if (typeof method !== 'string') return;
    let alias = this.mainSession;
    if (session_id) {
      const entry = [...this.sessions].find(([, native]) => native === session_id);
      if (!entry) return;
      alias = entry[0];
    }
    if (method === 'Fetch.requestPaused' && this.passthroughAuthSessions.has(session_id || undefined)) {
      void this.cdp('Fetch.continueRequest', { requestId: params.requestId }, session_id)
        .catch(() => { void this.close().catch(() => {}); });
      return;
    }
    if (method === 'Fetch.authRequired') {
      // Playwright routing enables Fetch authentication interception. Its
      // default context has no proxy credentials when attached over CDP, so
      // handle the trusted proxy challenge here instead of forwarding it.
      void this.cdp('Fetch.continueWithAuth', { requestId: params.requestId,
        authChallengeResponse: this.proxyAuthResponse(params, session_id) }, session_id)
        .catch(() => { void this.close().catch(() => {}); });
      return;
    }
    if (method === 'Target.attachedToTarget') {
      const target = params.targetInfo;
      if (!target || typeof params.sessionId !== 'string') return;
      // Aux attachments to the same Page are mapped by the explicit attach reply.
      if (target.targetId === this.targetId) return;
      if (!['iframe', 'worker', 'shared_worker', 'service_worker'].includes(target.type)) {
        void this.cdp('Target.detachFromTarget', { sessionId: params.sessionId }, session_id).catch(() => {});
        return;
      }
      this.targets.add(target.targetId);
      this.sessions.set(params.sessionId, params.sessionId);
      this.parents.set(params.sessionId, alias);
    }
    if (method === 'Target.detachedFromTarget') {
      const entry = [...this.sessions].find(([, native]) => native === params.sessionId);
      if (entry) {
        const parent = this.parents.get(entry[0]) ?? alias;
        this.emit({ method, params: { ...params, sessionId: entry[0] }, sessionId: parent });
        this.passthroughAuthSessions.delete(entry[1]);
        this.sessions.delete(entry[0]); this.parents.delete(entry[0]);
        return;
      }
    }
    if (method === 'Target.targetInfoChanged' && params.targetInfo?.targetId === this.targetId)
      this.targetInfo = { ...this.targetInfo, ...params.targetInfo };
    this.emit({ method, params, sessionId: alias });
  }

  private async dispatch(message: CdpMessage) {
    const { id, method, params = {}, sessionId } = message;
    if (id === undefined || !Number.isSafeInteger(id) || typeof method !== 'string') return;
    if (sessionId) this.pendingSessions.set(id, sessionId);
    try {
      let result: any;
      if (!sessionId || this.browserAliases.has(sessionId)) {
        switch (method) {
          case 'Browser.getVersion': result = await this.cdp(method); break;
          case 'Target.setAutoAttach':
            result = {};
            if (params.autoAttach && !this.rootAttached) {
              this.rootAttached = true;
              const info = await this.cdp('Target.getTargetInfo');
              if (info.targetInfo?.targetId !== this.targetId)
                throw new CrossnodeError('SCOPE_DENIED', 'Native browser target identity changed.');
              this.targetInfo = { ...info.targetInfo, ...this.targetInfo, url: info.targetInfo.url,
                title: info.targetInfo.title, browserContextId: info.targetInfo.browserContextId || this.targetInfo.browserContextId };
              this.emit({ method: 'Target.attachedToTarget', params: { sessionId: this.mainSession,
                targetInfo: this.targetInfo, waitingForDebugger: false } });
            }
            break;
          case 'Target.getTargetInfo':
            if (params.targetId && !this.targets.has(params.targetId))
              throw new CrossnodeError('SCOPE_DENIED', 'Target is outside this native browser.');
            result = params.targetId && params.targetId !== this.targetId
              ? await this.cdp(method, { targetId: params.targetId }) : { targetInfo: params.targetId ? this.targetInfo : {
              targetId: 'native-browser-root', type: 'browser', title: 'Crossnode scoped browser', url: '', attached: true } };
            break;
          case 'Target.getTargets': result = { targetInfos: [this.targetInfo] }; break;
          case 'Target.attachToBrowserTarget': {
            const alias = 'native-root-' + ++this.sequence;
            this.browserAliases.add(alias); result = { sessionId: alias }; break;
          }
          case 'Target.attachToTarget': {
            if (!this.targets.has(params.targetId))
              throw new CrossnodeError('SCOPE_DENIED', 'Target is outside this native browser.');
            const attached = await this.cdp(method, { targetId: params.targetId, flatten: true });
            const alias = 'native-aux-' + ++this.sequence;
            this.sessions.set(alias, attached.sessionId); this.parents.set(alias, sessionId ?? '');
            result = { sessionId: alias }; break;
          }
          case 'Target.detachFromTarget': {
            const native = this.sessions.get(params.sessionId);
            if (native) await this.cdp(method, { sessionId: native });
            else if (!this.browserAliases.has(params.sessionId))
              throw new CrossnodeError('SCOPE_DENIED', 'Unknown native browser session.');
            if (native) this.passthroughAuthSessions.delete(native);
            this.sessions.delete(params.sessionId); this.browserAliases.delete(params.sessionId);
            result = {}; break;
          }
          case 'Target.closeTarget':
            if (params.targetId !== this.targetId) throw new CrossnodeError('SCOPE_DENIED', 'Target is outside this browser.');
            await this.close(); result = { success: true }; break;
          default: throw new CrossnodeError('SCOPE_DENIED', 'Browser-root command is not available in a task page: ' + method);
        }
      } else {
        if (!this.sessions.has(sessionId)) throw new CrossnodeError('SCOPE_DENIED', 'Unknown task browser session.');
        if (method === 'Target.getTargets') result = { targetInfos: [this.targetInfo] };
        else if (method === 'Target.getTargetInfo' && params.targetId && !this.targets.has(params.targetId))
          throw new CrossnodeError('SCOPE_DENIED', 'Target is outside this browser.');
        else if (method === 'Target.detachFromTarget') {
          const allowed = [...this.sessions.values()].some((native) => native && native === params.sessionId);
          if (!allowed) throw new CrossnodeError('SCOPE_DENIED', 'Session is outside this task browser.');
          result = await this.cdp(method, params, this.sessions.get(sessionId));
        } else if (method.startsWith('Browser.') || (method.startsWith('Target.') &&
            !['Target.getTargetInfo', 'Target.setAutoAttach', 'Target.detachFromTarget'].includes(method)))
          throw new CrossnodeError('SCOPE_DENIED', 'Page session cannot access the native browser root.');
        else result = await this.cdp(method, params, this.sessions.get(sessionId));
      }
      this.emit({ id, sessionId, result });
    } catch (error) {
      this.emit({ id, sessionId, error: { code: -32000,
        message: (error instanceof CrossnodeError ? error.code + ': ' : '') + (error instanceof Error ? error.message : 'Native browser command failed.') } });
    }
  }

  disconnect(reason: string) {
    if (this.detached) return;
    this.detached = true; this.offBridge();
    this.passthroughAuthSessions.clear();
    // Playwright's transport close disposes the root session, but not pending
    // child callbacks. Settle them before it removes the message handler.
    for (const [id, sessionId] of this.pendingSessions) {
      this.transport.onmessage?.({ id, sessionId, error: { code: -32000, message: reason } });
    }
    this.pendingSessions.clear();
    this.transport.onclose?.(reason);
  }
  close(): Promise<void> {
    if (this.current.closed) return Promise.resolve();
    return this.closePromise ??= this.bridge.request('native.close', { browser_id: this.create.browser_id }, 10000)
      .then(() => { this.current.closed = true; this.changed('closed'); })
      .finally(() => this.disconnect('Native browser closed.'));
  }
}

export class NativeBrowserRuntime {
  private readonly bridge: NativeDesktopTransport;
  private readonly pages = new Map<string, NativePage>();
  constructor(bridge: NativeDesktopTransport) { this.bridge = bridge; }
  get ownerProfiles() { return this.bridge.ownerProfiles; }
  waitReady() { return this.bridge.waitReady(); }
  async clearProfile(slot: string) {
    const reply = await this.bridge.request('native.clearProfile', { owner_profile: slot });
    if (reply.cleared !== true || reply.owner_profile !== slot)
      throw new CrossnodeError('BROWSER_PROFILE_CLEAR_FAILED', 'Desktop did not confirm removal of this browser profile.');
  }

  async create(value: NativeBrowserCreate, signal?: AbortSignal): Promise<NativeBrowserSurface> {
    await this.bridge.waitReady(); signal?.throwIfAborted();
    if (this.pages.has(value.browser_id)) throw new CrossnodeError('VERSION_CONFLICT', 'Native browser ID already exists.');
    const { chromium } = await import('playwright-core');
    signal?.throwIfAborted();
    let native: NativePage | undefined;
    let browser: Browser | undefined;
    try {
      const reply = await this.bridge.request('native.create', value as unknown as Record<string, unknown>);
      signal?.throwIfAborted();
      if (value.owner_profile && reply.owner_profile !== value.owner_profile)
        throw new CrossnodeError('NATIVE_BROWSER_UNAVAILABLE', 'Desktop did not attach the project browser profile.');
      native = new NativePage(this.bridge, value, reply);
      this.pages.set(value.browser_id, native);
      native.subscribe((event) => { if (event.kind === 'closed') this.pages.delete(value.browser_id); });
      browser = await chromium.connectOverCDP(native.transport, { noDefaults: true, isLocal: true, timeout: 15000 });
      signal?.throwIfAborted();
      const context = browser.contexts()[0], page = context?.pages()[0];
      if (!context || !page || browser.contexts().length !== 1 || context.pages().length !== 1)
        throw new CrossnodeError('SCOPE_DENIED', 'Native browser did not expose exactly its assigned page.');
      const resourcePolicy = value.proxy && reply.resource_policy === 'native-proxy-v1'
        ? 'native-proxy-v1' as const : undefined;
      if (resourcePolicy) await native.initializeProxyAuthentication();
      signal?.throwIfAborted();
      const close = browser.close.bind(browser), owned = native;
      browser.close = async (options) => {
        try { await owned.close(); } finally { this.pages.delete(value.browser_id); await close(options); }
      };
      return { browser, context, page, control: native, ...(resourcePolicy ? { resourcePolicy } : {}) };
    } catch (error) {
      if (native) await native.close().catch(() => {});
      else await this.bridge.request('native.close', { browser_id: value.browser_id }, 10000).catch(() => {});
      this.pages.delete(value.browser_id);
      await browser?.close().catch(() => {});
      throw error;
    }
  }
  async dispose() {
    const results = await Promise.allSettled([...this.pages.values()].map((page) => page.close()));
    this.pages.clear();
    const errors = results.filter((result) => result.status === 'rejected');
    if (errors.length) throw new AggregateError(errors.map((result) => result.reason), 'Native browser cleanup failed.');
  }
}
