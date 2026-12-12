import { randomUUID } from 'node:crypto';
import type { ClientChannel } from 'ssh2';
import { CrossnodeError } from '../../contracts/src/error.ts';
import { readRuntimeStopDiagnostic, type RuntimeStopDiagnostic } from '../../contracts/src/runtime-stop-diagnostic.ts';
import { ControlFrameDecoder, writeControlFrame, singleTurnPayloadLimit, encodeControlFrameHeader } from '../../agent-host/src/remote-control-protocol.ts';
import {
  ControlStartupDiagnosticReader,
  controlFailureMessage,
  controlStartupMessages,
  isControlRuntimePhase,
  type ControlRuntimePhase,
  type ControlStartupDiagnostic,
} from '../../agent-host/src/remote-control-diagnostic.ts';

export interface RemoteControlHello {
  protocol: 1; root: string; version: string; epoch: string; uid: number; capabilities: string[];
  binding?: string;
}
export type RemoteControlFile = { name: string; bytes: string | Buffer };
export type RemoteControlSubscription = {
  data(payload: Buffer): void;
  end(): void;
  error(error: Error): void;
};
export type RemoteControlDiagnosticPhase =
  | 'proxy_bootstrap'
  | 'daemon_bootstrap'
  | 'connect'
  | 'prepare_layout'
  | 'prepare_bundle'
  | 'verify_bundle'
  | 'publish_manifest'
  | 'verify_stopped'
  | 'rpc'
  | 'rotation'
  | ControlRuntimePhase;

export class RemoteControlRequestError extends CrossnodeError {
  readonly delivery: 'not_sent' | 'unknown' | 'rejected';
  phase?: RemoteControlDiagnosticPhase;
  diagnostic?: RuntimeStopDiagnostic;
  startup?:Readonly<{phase:'proxy_bootstrap'|'daemon_bootstrap';exit_code?:number;signal?:string}>;
  constructor(code: string, message: string, delivery: 'not_sent' | 'unknown' | 'rejected', phase?: RemoteControlDiagnosticPhase) {
    super(code, message); this.delivery = delivery; this.phase = phase;
  }
}
const timingMethods = ['proxy_connect','connect','hello','inspect','start','start_checked','attach','verify_bundle','stage','publish_turn','commit','discard','request_stop','request_idle_stop','owner','write','remove','unsubscribe','diagnostics'] as const;
export type RemoteControlTiming = {
  method: typeof timingMethods[number] | 'other';
  elapsed_ms: number;
  server_ms?: number;
  queue_ms?: number;
  outcome: 'succeeded' | 'rejected' | 'unknown' | 'not_sent';
  reused?: boolean;
  shared?: boolean;
};
export type RemoteControlTimingListener = (timing: Readonly<RemoteControlTiming>) => void;
export type RemoteControlDiagnostic = {
  recorded_at: string;
  request_id?: string;
  method: RemoteControlTiming['method'] | 'rotate';
  phase: RemoteControlDiagnosticPhase;
  code: string;
  outcome: 'succeeded' | 'rejected' | 'unknown' | 'not_sent';
  service_epoch?: string;
  target_version?: string;
  running_version?: string;
  elapsed_ms: number;
  server_ms?: number;
  queue_ms?: number;
  diagnostic?: RuntimeStopDiagnostic;
  startup?: Readonly<{ phase: 'proxy_bootstrap' | 'daemon_bootstrap'; exit_code?: number; signal?: string }>;
};
export type RemoteControlDiagnosticListener = (diagnostic: Readonly<RemoteControlDiagnostic>) => void;
export interface RemoteControlRouteHealth {
  generation: number;
  attempt_id: string | null;
  connected: boolean;
  opening: boolean;
  draining_channels: number;
  pending_requests: number;
  active_subscriptions: number;
  last_received_at: number;
  last_activity_at: number;
  service_epoch: string | null;
}

const timingMethod = (method: string): RemoteControlTiming['method'] =>
  (timingMethods as readonly string[]).includes(method) ? method as RemoteControlTiming['method'] : 'other';
const duration = (value: number) => Math.round(Math.max(0, value) * 1000) / 1000;
const remoteTiming = (value: unknown): Pick<RemoteControlTiming,'server_ms'|'queue_ms'> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const row=value as Record<string,unknown>;
  if (Object.keys(row).length!==2 || !['server_ms','queue_ms'].every(key =>
      typeof row[key]==='number' && Number.isFinite(row[key]) && row[key]>=0 && row[key]<=86400000)) return;
  return {server_ms:row.server_ms as number,queue_ms:row.queue_ms as number};
};
const timingOutcome = (error?: Error): RemoteControlTiming['outcome'] => !error ? 'succeeded' :
  error instanceof RemoteControlRequestError ? error.delivery : 'unknown';
const safeCode = (value: unknown): string =>
  typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : 'REMOTE_CONTROL_FAILED';
const safeEpoch = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value) ? value : undefined;
const safeVersion = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
const safeRequestId = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value) ? value : undefined;
const LEGACY_ROTATION_THRESHOLD = 60000;
const DIAGNOSTIC_HISTORY_LIMIT = 100;

type Pending = {
  channel: ClientChannel;
  sent: boolean;
  validateResult?: (result: unknown) => Error | undefined;
  finish(error?: Error, result?: unknown, timing?: unknown): void;
  touch(): void;
};
type Options = {
  open(signal: AbortSignal): Promise<ClientChannel>;
  expectedRoot: string;
  expectedVersion: string;
  expectedBinding?: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Optional explicit per-connection request budget before graceful drain & rotation.
   * Legacy daemons without `bounded_request_window` automatically rotate at 60,000. */
  maxRequestsPerConnection?: number;
};
const cancelled = (sent = false) => new RemoteControlRequestError('CANCELLED', 'Cloud control request cancelled.', sent ? 'unknown' : 'not_sent');
const disconnected = (sent = true) => new RemoteControlRequestError('DISCONNECTED', 'Cloud control connection was lost; the request was not replayed.', sent ? 'unknown' : 'not_sent');
const protocolError = () => new RemoteControlRequestError('REMOTE_CONTROL_PROTOCOL_ERROR', 'Cloud control protocol validation failed.', 'unknown');
const startupSignals=new Set(['HUP','INT','QUIT','ILL','TRAP','ABRT','BUS','FPE','KILL','USR1','SEGV','USR2','PIPE','ALRM','TERM','CHLD','CONT','STOP','TSTP','TTIN','TTOU','XCPU','XFSZ','VTALRM','PROF','WINCH','IO','SYS']);
const remoteFailure = (value: unknown) => {
  const row = value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  const code = typeof row?.code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(row.code) ? row.code : 'REMOTE_CONTROL_REJECTED';
  const phase = isControlRuntimePhase(row?.phase) ? row.phase : undefined;
  const diagnostic = code==='REMOTE_RUNTIME_UNCONFIRMED'||code==='RUNTIME_STILL_RUNNING'
    ? readRuntimeStopDiagnostic(row?.diagnostic) : undefined;
  const detail = diagnostic ? ' [' + diagnostic.stage + (diagnostic.errno ? ' ' + diagnostic.errno : '') + ']' : '';
  const error = new RemoteControlRequestError(code, controlFailureMessage(code) + detail, 'rejected', phase);
  if (diagnostic) error.diagnostic = diagnostic;
  return error;
};

/** One reusable SSH proxy, shared by independently owned conversations. Only
 * connection establishment is shared/recreated. Requests are never replayed. */
export class RemoteControlClient {
  private channel?: ClientChannel;
  private hello?: RemoteControlHello;
  private generation = 0;
  private attemptId?: string;
  private channelGenerations = new WeakMap<ClientChannel, { generation: number; attempt_id: string }>();
  private channelRequests = 0;
  private drainingChannels = new Set<ClientChannel>();
  private drainingHellos = new Map<ClientChannel, RemoteControlHello>();
  private drainingTimers = new Map<ClientChannel, ReturnType<typeof setTimeout>>();
  private opening?: Promise<RemoteControlHello>;
  private openingAbort?: AbortController;
  private openingTimings?: RemoteControlTiming[];
  private timingListeners = new Set<RemoteControlTimingListener>();
  private diagnosticListeners = new Set<RemoteControlDiagnosticListener>();
  private diagnostics: RemoteControlDiagnostic[] = [];
  private closed = false;
  private pending = new Map<string, Pending>();
  private stages = new Map<string, ClientChannel>();
  private subscriptions = new Map<string, RemoteControlSubscription>();
  private subscriptionChannels = new Map<string, ClientChannel>();
  private disconnectedListeners = new Set<(error: Error) => void>();
  private readonly connectTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly options: Options;
  private receivedAt = 0;
  private lastActivityWallAt = Date.now();

  constructor(options: Options) {
    this.options = options;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 20000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60000;
    if (!Number.isFinite(this.connectTimeoutMs) || this.connectTimeoutMs <= 0 ||
        !Number.isFinite(this.requestTimeoutMs) || this.requestTimeoutMs <= 0)
      throw new Error('Invalid cloud control deadline.');
    if (options.maxRequestsPerConnection !== undefined &&
        (!Number.isSafeInteger(options.maxRequestsPerConnection) || options.maxRequestsPerConnection < 1))
      throw new Error('Invalid cloud control request budget.');
  }
  get connected(): boolean { return !!this.channel && !!this.hello && !this.closed; }
  get currentHello(): RemoteControlHello | undefined { return this.hello; }
  get currentChannel(): ClientChannel | undefined { return this.channel; }
  get connectionGeneration(): number { return this.generation; }
  get currentAttemptId(): string | undefined { return this.attemptId; }
  routeHealth(): Readonly<RemoteControlRouteHealth> {
    return Object.freeze({
      generation: this.generation,
      attempt_id: this.attemptId ?? null,
      connected: this.connected,
      opening: !!this.opening,
      draining_channels: this.drainingChannels.size,
      pending_requests: this.pending.size,
      active_subscriptions: this.subscriptions.size,
      last_received_at: this.receivedAt,
      last_activity_at: this.lastActivityWallAt,
      service_epoch: this.hello?.epoch ?? null,
    });
  }
  /** True while any request, stage, subscription, listener, connect or drain is active. */
  get hasActiveWork(): boolean {
    return this.pending.size > 0 || this.stages.size > 0 || this.subscriptions.size > 0 ||
      this.disconnectedListeners.size > 0 || !!this.opening || this.drainingChannels.size > 0;
  }
  get lastActivityAt(): number { return this.lastActivityWallAt; }
  /** Registration transfers the authenticated channel; future reconnects use the registered node. */
  rebindOpen(open: (signal: AbortSignal) => Promise<ClientChannel>) { this.options.open = open; }
  /** Raw-byte activity includes frames still being transferred/decoded. */
  get lastReceivedAt(): number { return this.receivedAt; }
  onDisconnect(listener: (error: Error) => void): () => void {
    this.disconnectedListeners.add(listener);
    return () => { this.disconnectedListeners.delete(listener); };
  }

  onTiming(listener: RemoteControlTimingListener): () => void {
    this.timingListeners.add(listener);
    return () => { this.timingListeners.delete(listener); };
  }
  onDiagnostic(listener: RemoteControlDiagnosticListener): () => void {
    this.diagnosticListeners.add(listener);
    return () => { this.diagnosticListeners.delete(listener); };
  }
  recentDiagnostics(): ReadonlyArray<Readonly<RemoteControlDiagnostic>> {
    return this.diagnostics.map(item => Object.freeze({ ...item }));
  }
  private emitTiming(timing: RemoteControlTiming, scoped?: RemoteControlTimingListener): void {
    for (const listener of [...this.timingListeners, ...(scoped ? [scoped] : [])]) {
      try { listener(Object.freeze({...timing})); } catch { /* Metrics never own request completion. */ }
    }
  }
  private emitDiagnostic(entry: RemoteControlDiagnostic, scoped?: RemoteControlDiagnosticListener): void {
    const frozen = Object.freeze({ ...entry });
    this.diagnostics.push(frozen);
    if (this.diagnostics.length > DIAGNOSTIC_HISTORY_LIMIT) {
      this.diagnostics.splice(0, this.diagnostics.length - DIAGNOSTIC_HISTORY_LIMIT);
    }
    for (const listener of [...this.diagnosticListeners, ...(scoped ? [scoped] : [])]) {
      try { listener(frozen); } catch { /* Diagnostics never own request completion. */ }
    }
  }
  private helloFor(channel: ClientChannel): RemoteControlHello | undefined {
    return this.channel === channel ? this.hello : this.drainingHellos.get(channel);
  }
  private ownsChannel(channel: ClientChannel): boolean {
    return this.channel === channel || this.drainingChannels.has(channel);
  }
  private shouldRotate(hello: RemoteControlHello): boolean {
    const budget = this.options.maxRequestsPerConnection
      ?? (hello.capabilities.includes('bounded_request_window') ? undefined : LEGACY_ROTATION_THRESHOLD);
    return budget !== undefined && this.channelRequests >= budget;
  }
  private hasChannelWork(channel: ClientChannel): boolean {
    for (const task of this.pending.values()) if (task.channel === channel) return true;
    for (const owner of this.stages.values()) if (owner === channel) return true;
    return false;
  }
  private finishDrainIfIdle(channel: ClientChannel): void {
    if (!this.drainingChannels.has(channel) || this.hasChannelWork(channel)) return;
    const hello = this.drainingHellos.get(channel);
    this.retireDrainingChannel(channel, new RemoteControlRequestError('DISCONNECTED', 'Cloud control connection rotated; re-attaching from saved cursor.', 'unknown', 'rotation'), true, hello);
  }
  private retireDrainingChannel(channel: ClientChannel, error: Error, cleanRotation: boolean, hello?: RemoteControlHello): void {
    if (!this.drainingChannels.has(channel)) return;
    this.drainingChannels.delete(channel);
    const savedHello = hello ?? this.drainingHellos.get(channel);
    this.drainingHellos.delete(channel);
    const timer = this.drainingTimers.get(channel);
    if (timer) { clearTimeout(timer); this.drainingTimers.delete(channel); }
    for (const [id, owner] of this.stages) if (owner === channel) this.stages.delete(id);
    for (const task of [...this.pending.values()])
      if (task.channel === channel) task.finish(error instanceof RemoteControlRequestError
        ? new RemoteControlRequestError(error.code, error.message, task.sent ? 'unknown' : 'not_sent', error.phase) : disconnected(task.sent));
    const affectedSubscriptions: Array<[string, RemoteControlSubscription]> = [];
    for (const [subId, owner] of [...this.subscriptionChannels]) {
      if (owner !== channel) continue;
      this.subscriptionChannels.delete(subId);
      const handlers = this.subscriptions.get(subId);
      if (handlers) { this.subscriptions.delete(subId); affectedSubscriptions.push([subId, handlers]); }
    }
    channel.close();
    if (cleanRotation) {
      this.emitDiagnostic({
        recorded_at: new Date().toISOString(),
        method: 'rotate',
        phase: 'rotation',
        code: 'CONNECTION_ROTATED',
        outcome: 'succeeded',
        service_epoch: safeEpoch(savedHello?.epoch),
        target_version: safeVersion(this.options.expectedVersion),
        running_version: safeVersion(savedHello?.version),
        elapsed_ms: 0,
      });
    }
    for (const [, handlers] of affectedSubscriptions) {
      try { handlers.error(error); } catch { /* Isolate callback failures. */ }
    }
  }

  private lose(channel: ClientChannel, error: Error = disconnected()): void {
    if (this.drainingChannels.has(channel)) {
      this.retireDrainingChannel(channel, error, false);
      return;
    }
    if (this.channel !== channel) return;
    this.channel = undefined; this.hello = undefined; this.channelRequests = 0;
    for (const [id, owner] of this.stages) if (owner === channel) this.stages.delete(id);
    for (const [subId, owner] of [...this.subscriptionChannels]) if (owner === channel) this.subscriptionChannels.delete(subId);
    for (const task of [...this.pending.values()])
      if (task.channel === channel) task.finish(error instanceof RemoteControlRequestError
        ? new RemoteControlRequestError(error.code, error.message, task.sent ? 'unknown' : 'not_sent', error.phase) : disconnected(task.sent));
    channel.close();
    for (const listener of this.disconnectedListeners) {
      try { listener(error); } catch { /* A consumer cannot invalidate another consumer's cleanup. */ }
    }
  }

  private receive(channel: ClientChannel, meta: Record<string, any>, payload: Buffer): void {
    if (!this.ownsChannel(channel)) return;
    this.lastActivityWallAt = Date.now();
    if (meta.type === 'response' && typeof meta.id === 'string' && typeof meta.ok === 'boolean' && payload.length === 0) {
      const task = this.pending.get(meta.id);
      // A timed-out/cancelled request can still have a late response. It may
      // settle remotely, but that response must not settle a different request.
      if (!task || task.channel !== channel) return;
      task.finish(meta.ok ? task.validateResult?.(meta.result) : remoteFailure(meta.error), meta.result, meta.timing);
      return;
    }
    if (meta.type === 'event' && typeof meta.subscription === 'string' && ['data', 'end', 'error'].includes(meta.event)) {
      const subscription = this.subscriptions.get(meta.subscription);
      if (!subscription) return;
      this.subscriptionChannels.set(meta.subscription, channel);
      if (meta.event !== 'data') {
        this.subscriptions.delete(meta.subscription);
        this.subscriptionChannels.delete(meta.subscription);
      }
      try {
        if (meta.event === 'data') subscription.data(payload);
        else if (meta.event === 'end') subscription.end();
        else {
          const err = remoteFailure(meta.error);
          const hello = this.helloFor(channel);
          this.emitDiagnostic({
            recorded_at: new Date().toISOString(),
            method: 'attach',
            phase: err.phase ?? 'stream',
            code: safeCode(err.code),
            outcome: 'rejected',
            service_epoch: safeEpoch(hello?.epoch),
            target_version: safeVersion(this.options.expectedVersion),
            running_version: safeVersion(hello?.version),
            elapsed_ms: 0,
          });
          subscription.error(err);
        }
      } catch (error) {
        this.subscriptions.delete(meta.subscription);
        this.subscriptionChannels.delete(meta.subscription);
        this.sendUnsubscribe(channel, meta.subscription);
        try { subscription.error(error instanceof Error ? error : protocolError()); } catch { /* Isolate callback failures. */ }
      }
      return;
    }
    throw protocolError();
  }

  private waitFor<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(cancelled());
    return new Promise<T>((resolve, reject) => {
      const abort = () => { signal.removeEventListener('abort', abort); reject(cancelled()); };
      signal.addEventListener('abort', abort, { once: true });
      promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
        error => { signal.removeEventListener('abort', abort); reject(error); });
    });
  }

  async connect(signal?: AbortSignal, onTiming?: RemoteControlTimingListener): Promise<RemoteControlHello> {
    const began=performance.now();
    if (signal?.aborted) throw cancelled();
    if (this.closed) throw disconnected(false);
    if (this.channel && this.hello) {
      this.lastActivityWallAt = Date.now();
      this.emitTiming({method:'connect',elapsed_ms:0,outcome:'succeeded',reused:true,shared:false},onTiming);
      return this.hello;
    }
    const shared=!!this.opening;
    if (!this.opening) {
      const abort = new AbortController(); this.openingAbort = abort;
      let deadlineExpired=false;
      const timer = setTimeout(() => {deadlineExpired=true;abort.abort();}, this.connectTimeoutMs);
      const timings: RemoteControlTiming[]=[]; this.openingTimings=timings;
      const capture: RemoteControlTimingListener=timing=>{timings.push({...timing});};
      const task = (async () => {
        let channel: ClientChannel | undefined;
        let startupDiagnostic:ControlStartupDiagnostic|undefined,exitCode:number|undefined,exitSignal:string|undefined,handshakeComplete=false;
        const attemptGeneration = ++this.generation;
        const attemptId = randomUUID();
        this.attemptId = attemptId;
        const startupFailure=()=>{
          if(handshakeComplete||!startupDiagnostic&&exitCode===undefined&&!exitSignal)return;
          const suffix=exitSignal?'（信号 '+exitSignal+'）':exitCode!==undefined?'（退出码 '+exitCode+'）':'';
          const error=new RemoteControlRequestError(startupDiagnostic?.code??'CONTROL_PROXY_EXITED',
            startupDiagnostic?controlStartupMessages[startupDiagnostic.code]:'云端控制代理在握手完成前退出'+suffix+'。','not_sent',
            startupDiagnostic?.phase??'proxy_bootstrap');
          error.startup=Object.freeze({phase:startupDiagnostic?.phase??'proxy_bootstrap',
            ...(exitCode===undefined?{}:{exit_code:exitCode}),...(exitSignal?{signal:exitSignal}:{})});
          return error;
        };
        try {
          const proxyBegan=performance.now();
          try {
            channel = await this.options.open(abort.signal);
            this.emitTiming({method:'proxy_connect',elapsed_ms:duration(performance.now()-proxyBegan),outcome:'succeeded'},capture);
          } catch (error) {
            this.emitTiming({method:'proxy_connect',elapsed_ms:duration(performance.now()-proxyBegan),outcome:timingOutcome(error instanceof Error?error:disconnected(false))},capture);
            throw error;
          }
          if (this.closed || abort.signal.aborted || this.generation !== attemptGeneration) { channel.close(); throw disconnected(false); }
          this.channel = channel; this.channelRequests = 0; this.receivedAt = performance.now(); this.lastActivityWallAt = Date.now();
          this.channelGenerations.set(channel, { generation: attemptGeneration, attempt_id: attemptId });
          const owned = channel, decoder = new ControlFrameDecoder(),diagnostics=new ControlStartupDiagnosticReader();
          const isOwnedGeneration = () => this.ownsChannel(owned) && this.channelGenerations.get(owned)?.generation === attemptGeneration;
          owned.stderr.on('data',(bytes:Buffer)=>{
            if(this.channel!==owned||this.generation!==attemptGeneration||handshakeComplete)return;
            startupDiagnostic??=diagnostics.push(Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes));
          });
          owned.on('data', (bytes: Buffer) => {
            if (!isOwnedGeneration()) return;
            if (bytes.length) { this.receivedAt = performance.now(); this.lastActivityWallAt = Date.now(); }
            try { for (const frame of decoder.push(bytes)) this.receive(owned, frame.meta, frame.payload); }
            catch { this.lose(owned, protocolError()); }
          });
          const captureExit=(code?:number,signal?:string)=>{
            if(typeof code==='number'&&Number.isInteger(code)&&code>=0&&code<=255)exitCode=code;
            const normalized=typeof signal==='string'?signal.replace(/^SIG/,''):'';
            if(startupSignals.has(normalized))exitSignal='SIG'+normalized;
          };
          owned.once('exit',captureExit);
          owned.on('error', () => { if (isOwnedGeneration()) this.lose(owned,startupFailure()??disconnected()); });
          owned.once('close', (code?:number,signal?:string) => { captureExit(code,signal); if (isOwnedGeneration()) this.lose(owned,startupFailure()??disconnected()); });
          // Before hello, stdout EOF can precede SSH's exit-status/stderr.
          // Wait for close (or the existing handshake deadline) to retain it.
          owned.once('end', () => { if(handshakeComplete && isOwnedGeneration()) this.lose(owned); });
          const hello = await this.call<RemoteControlHello>(owned, 'hello', {}, abort.signal, this.connectTimeoutMs,undefined,capture);
          if (hello?.protocol !== 1 || hello.root !== this.options.expectedRoot || hello.version !== this.options.expectedVersion ||
              (this.options.expectedBinding !== undefined && hello.binding !== this.options.expectedBinding) ||
              typeof hello.epoch !== 'string' || !hello.epoch || !Number.isSafeInteger(hello.uid) || hello.uid < 0 ||
              !Array.isArray(hello.capabilities) || hello.capabilities.some(value => typeof value !== 'string'))
            throw new RemoteControlRequestError('REMOTE_CONTROL_UNSUPPORTED', 'Cloud control service identity or protocol does not match.', 'not_sent', 'connect');
          if (this.channel !== owned || this.generation !== attemptGeneration || this.closed || abort.signal.aborted) throw disconnected(false);
          this.hello = hello;handshakeComplete=true;
          return hello;
        } catch (error) {
          // The shared handshake's own deadline is a transport failure. It
          // must not masquerade as the user's cancellation and permanently
          // stop a durable observer from reconnecting to its existing worker.
          const failure=deadlineExpired?disconnected(!!channel):startupFailure()??error;
          const errObj = failure instanceof Error ? failure : protocolError();
          this.emitDiagnostic({
            recorded_at: new Date().toISOString(),
            method: 'connect',
            phase: (errObj instanceof RemoteControlRequestError && errObj.phase) ? errObj.phase : 'connect',
            code: safeCode((errObj as { code?: unknown }).code),
            outcome: timingOutcome(errObj),
            target_version: safeVersion(this.options.expectedVersion),
            elapsed_ms: duration(performance.now() - began),
            ...(errObj instanceof RemoteControlRequestError && errObj.startup ? { startup: errObj.startup } : {}),
          });
          if (channel) this.lose(channel, errObj);
          throw failure;
        } finally { clearTimeout(timer); }
      })();
      this.opening = task;
      void task.finally(() => {
        if (this.opening === task) this.opening = undefined;
        if (this.openingAbort === abort) this.openingAbort = undefined;
      }).catch(() => {});
    }
    const timings=this.openingTimings;
    let error: Error | undefined;
    try { return await this.waitFor(this.opening, signal); }
    catch (failure) { error=failure instanceof Error?failure:disconnected(false); throw failure; }
    finally {
      // Shared-flight spans use their own monotonic clock. They may overlap a
      // joining caller's wait; do not sum them with the connect total.
      if (onTiming) for (const timing of timings ?? []) {
        try { onTiming(Object.freeze({...timing,shared})); } catch { /* Observer only. */ }
      }
      this.emitTiming({method:'connect',elapsed_ms:duration(performance.now()-began),outcome:timingOutcome(error),reused:false,shared},onTiming);
    }
  }

  /** Rotate cleanly onto a fresh channel when a connection reaches its request
   * budget. In-flight requests and uncommitted stages finish on the draining
   * channel; nothing is ever replayed; observers re-attach from saved cursors. */
  private async ensureFreshChannel(signal?: AbortSignal, onTiming?: RemoteControlTimingListener): Promise<{ channel: ClientChannel; hello: RemoteControlHello }> {
    let hello = await this.connect(signal, onTiming);
    let channel = this.channel;
    if (!channel) throw disconnected(false);
    if (!this.shouldRotate(hello)) return { channel, hello };
    const oldChannel = channel, oldHello = hello;
    this.drainingChannels.add(oldChannel);
    this.drainingHellos.set(oldChannel, oldHello);
    const drainTimer = setTimeout(() => {
      this.retireDrainingChannel(oldChannel, disconnected(true), false, oldHello);
    }, this.requestTimeoutMs);
    drainTimer.unref?.();
    this.drainingTimers.set(oldChannel, drainTimer);
    this.channel = undefined; this.hello = undefined; this.channelRequests = 0;
    try {
      hello = await this.connect(signal, onTiming);
      channel = this.channel;
      if (!channel) throw disconnected(false);
      return { channel, hello };
    } finally {
      this.finishDrainIfIdle(oldChannel);
    }
  }

  private begin<T>(channel: ClientChannel, id: string, signal: AbortSignal | undefined, timeoutMs: number, method: string, onTiming?: RemoteControlTimingListener) {
    let resolve!: (value: T) => void, reject!: (error: Error) => void;
    const done = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    void done.catch(() => {});
    let settled = false, timer: ReturnType<typeof setTimeout>;
    const began=performance.now();
    this.lastActivityWallAt = Date.now();
    const task: Pending = {
      channel, sent: false,
      finish: (error, result, timing) => {
        if (settled) return; settled = true;
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        if (this.pending.get(id) === task) this.pending.delete(id);
        this.lastActivityWallAt = Date.now();
        const remote = remoteTiming(timing);
        const elapsed = duration(performance.now()-began);
        const observed={method:timingMethod(method),elapsed_ms:elapsed,...remote,outcome:timingOutcome(error)};
        if (error) {
          const hello = this.helloFor(channel);
          this.emitDiagnostic({
            recorded_at: new Date().toISOString(),
            request_id: safeRequestId(id),
            method: observed.method,
            phase: (error instanceof RemoteControlRequestError && error.phase) ? error.phase : 'rpc',
            code: safeCode((error as { code?: unknown }).code),
            outcome: observed.outcome,
            service_epoch: safeEpoch(hello?.epoch),
            target_version: safeVersion(this.options.expectedVersion),
            running_version: safeVersion(hello?.version),
            elapsed_ms: elapsed,
            ...(remote ?? {}),
            ...(error instanceof RemoteControlRequestError && error.startup ? { startup: error.startup } : {}),
            ...(error instanceof RemoteControlRequestError && error.diagnostic ? { diagnostic: error.diagnostic } : {}),
          });
        }
        error ? reject(error) : resolve(result as T);
        this.emitTiming(observed,onTiming);
        if (this.drainingChannels.has(channel)) this.finishDrainIfIdle(channel);
      },
      touch: () => { clearTimeout(timer); timer = setTimeout(() => task.finish(disconnected(task.sent)), timeoutMs); },
    };
    const abort = () => task.finish(cancelled(task.sent));
    this.pending.set(id, task);
    signal?.addEventListener('abort', abort, { once: true });
    task.touch();
    if (signal?.aborted) abort();
    return { done, task, active: () => !settled };
  }

  private startWrite(channel: ClientChannel, meta: Record<string, unknown>, payload?: Buffer): { ok: boolean; done: Promise<void> } {
    if (this.closed || !this.ownsChannel(channel)) {
      const done = Promise.reject(disconnected(false));
      void done.catch(() => {});
      return { ok: false, done };
    }
    let ok = true;
    const done = new Promise<void>((resolve, reject) => {
      try {
        ok = writeControlFrame(channel, meta, payload, (error?: Error | null) => error ? reject(disconnected()) : resolve());
      } catch {
        reject(disconnected());
      }
    });
    void done.catch(() => {});
    return { ok, done };
  }

  private async write(channel: ClientChannel, meta: Record<string, unknown>, payload?: Buffer): Promise<void> {
    await this.startWrite(channel, meta, payload).done;
  }

  private async call<T>(channel: ClientChannel, method: string, params: unknown, signal?: AbortSignal, timeoutMs = this.requestTimeoutMs, payload?: Buffer, onTiming?: RemoteControlTimingListener): Promise<T> {
    const id = randomUUID(), operation = this.begin<T>(channel, id, signal, timeoutMs, method, onTiming);
    if (!operation.active()) return operation.done;
    if (method === 'publish_turn') operation.task.validateResult = value =>
      (value as {committed?:unknown} | null)?.committed === true ? undefined : protocolError();
    try {
      // Conservatively mark immediately before handing bytes to SSH. A failed
      // write callback cannot prove that none of the frame reached the peer.
      operation.task.sent = true;
      if (this.channel === channel) this.channelRequests++;
      if (method === 'attach' && params && typeof params === 'object') {
        const subId = (params as Record<string, unknown>).subscription;
        if (typeof subId === 'string' && this.subscriptions.has(subId)) this.subscriptionChannels.set(subId, channel);
      }
      const sending = this.write(channel, { type: 'request', id, method, params }, payload);
      void sending.catch(error => operation.task.finish(error));
      return await operation.done;
    } catch (error) {
      operation.task.finish(error instanceof Error ? error : disconnected());
      return operation.done;
    }
  }

  async request<T = any>(method: string, params: unknown, signal?: AbortSignal, payload?: Buffer, onTiming?: RemoteControlTimingListener): Promise<T> {
    if (method === 'discard' && params && typeof params === 'object') {
      const stageId = String((params as Record<string, unknown>).stage_id ?? '');
      const stagedChannel = stageId ? this.stages.get(stageId) : undefined;
      if (stagedChannel && this.drainingChannels.has(stagedChannel)) {
        this.stages.delete(stageId);
        return this.call<T>(stagedChannel, method, params, signal, this.requestTimeoutMs, payload, onTiming);
      }
      if (stageId) this.stages.delete(stageId);
    }
    const { channel, hello } = await this.ensureFreshChannel(signal);
    if (method !== 'hello' && !hello.capabilities.includes(method))
      throw new RemoteControlRequestError('REMOTE_CONTROL_UNSUPPORTED', 'Cloud control method is not supported.', 'not_sent');
    if (signal?.aborted) throw cancelled();
    return this.call<T>(channel, method, params, signal, this.requestTimeoutMs, payload, onTiming);
  }

  /** Optional read-only reuse must not open a proxy just to check a cache.
   * A lost verification reply may fall back to the existing verifier, never
   * to a speculative worker start or an unverified code location. */
  async verifyBundle(params: unknown, signal?: AbortSignal, onTiming?: RemoteControlTimingListener): Promise<{directory:string|null}|undefined> {
    if(signal?.aborted)throw cancelled();
    const channel=this.channel,hello=this.hello;
    if(this.closed||!channel||!hello?.capabilities.includes('verify_bundle')||this.shouldRotate(hello))return;
    return this.call(channel,'verify_bundle',params,signal,Math.min(this.requestTimeoutMs,5000),undefined,onTiming);
  }

  /** False is only possible BEFORE the publication callback. Once a frame may
   * have reached the proxy there is no retry or fallback to a second command. */
  async publishSmallTurn(record: unknown, files: readonly RemoteControlFile[],
    authorize: (uid:number) => void, signal: AbortSignal, onTiming?: RemoteControlTimingListener): Promise<boolean> {
    if (files.length !== 4) return false;
    const manifest = files.map(file=>({name:file.name,size:Buffer.byteLength(file.bytes)}));
    const total = manifest.reduce((sum, file) => sum + file.size, 0);
    if (total > singleTurnPayloadLimit) return false;
    const { channel, hello } = await this.ensureFreshChannel(signal);
    if (!hello.capabilities.includes('publish_turn')) return false;
    const params = {record,files:manifest};
    encodeControlFrameHeader({type:'request',id:'x'.repeat(36),method:'publish_turn',params},total);
    const payload = Buffer.concat(files.map(file=>typeof file.bytes==='string'?Buffer.from(file.bytes):file.bytes),total);
    const check = () => {
      if (signal.aborted) throw cancelled();
      if (this.closed || channel.destroyed || !this.ownsChannel(channel) || this.helloFor(channel)!==hello)
        throw disconnected(false);
    };
    check();
    authorize(hello.uid);
    check();
    // call writes synchronously on this exact channel before its first await.
    await this.call(channel,'publish_turn',params,signal,this.requestTimeoutMs,payload,onTiming);
    return true;
  }

  /** A staged turn belongs to one proxy connection. Never reconnect a commit:
   * the remote peer discards uncommitted staging when that connection closes. */
  async commitStage(stageId: string, beforePublish: () => void, signal?: AbortSignal, onTiming?: RemoteControlTimingListener): Promise<void> {
    const channel = this.stages.get(stageId);
    const hello = channel ? this.helloFor(channel) : undefined;
    const valid = () => !this.closed && !!channel && this.ownsChannel(channel) && !!hello;
    if (signal?.aborted) throw cancelled();
    if (!valid()) throw disconnected(false);
    if (!hello!.capabilities.includes('commit'))
      throw new RemoteControlRequestError('REMOTE_CONTROL_UNSUPPORTED', 'Cloud control commit is not supported.', 'not_sent');
    beforePublish();
    if (signal?.aborted) throw cancelled();
    if (!valid()) throw disconnected(false);
    this.stages.delete(stageId);
    await this.call(channel!, 'commit', { stage_id: stageId }, signal,this.requestTimeoutMs,undefined,onTiming);
  }

  /** The staging response arrives only after all bounded chunks and finish.
   * Streams chunks through a bounded in-flight pipeline with capability-negotiated
   * chunk sizing (256 KiB on updated servers, 64 KiB on legacy servers) and zero
   * per-chunk round trip, base64 copy, or premature commit. */
  async stage(record: unknown, files: readonly RemoteControlFile[], signal?: AbortSignal, onTiming?: RemoteControlTimingListener): Promise<{ stage_id: string }> {
    const { channel, hello } = await this.ensureFreshChannel(signal);
    if (!hello.capabilities.includes('stage')) throw new RemoteControlRequestError('REMOTE_CONTROL_UNSUPPORTED', 'Cloud control staging is not supported.', 'not_sent');
    const id = randomUUID(), operation = this.begin<{stage_id:string}>(channel, id, signal, this.requestTimeoutMs, 'stage', onTiming);
    let finishSent = false;
    operation.task.validateResult = () => finishSent ? undefined : protocolError();
    const chunkSize = hello.capabilities.includes('stage_chunk_256k') ? 256 * 1024 : 64 * 1024;
    const maxInFlightChunks = 8;
    const maxInFlightBytes = 1024 * 1024;
    const inFlight = new Set<Promise<void>>();
    let inFlightBytes = 0;
    let firstWriteError: unknown;
    const assertStageAlive = async () => {
      if (firstWriteError !== undefined) throw firstWriteError;
      if (!operation.active()) { await operation.done; throw disconnected(operation.task.sent); }
      if (channel.destroyed || !this.ownsChannel(channel) || this.closed) throw disconnected(operation.task.sent);
      if (signal?.aborted) throw cancelled(operation.task.sent);
    };
    const writeSync = async (meta: Record<string, unknown>, payload?: Buffer) => {
      await assertStageAlive();
      operation.task.sent = true; operation.task.touch();
      await Promise.race([this.write(channel, meta, payload), operation.done]);
    };
    const enqueueChunk = async (meta: Record<string, unknown>, payload: Buffer) => {
      await assertStageAlive();
      while (inFlight.size >= maxInFlightChunks || inFlightBytes >= maxInFlightBytes) {
        await Promise.race([...inFlight, operation.done]);
        await assertStageAlive();
      }
      operation.task.sent = true; operation.task.touch();
      const { done } = this.startWrite(channel, meta, payload);
      const size = payload.length;
      inFlightBytes += size;
      const tracked = done.then(
        () => {
          inFlightBytes = Math.max(0, inFlightBytes - size);
          inFlight.delete(tracked);
          if (operation.active()) operation.task.touch();
        },
        (err) => {
          inFlightBytes = Math.max(0, inFlightBytes - size);
          inFlight.delete(tracked);
          if (firstWriteError === undefined) firstWriteError = err;
        },
      );
      inFlight.add(tracked);
      if (inFlightBytes >= maxInFlightBytes || (channel.writableLength ?? 0) >= maxInFlightBytes) {
        await Promise.race([...inFlight, operation.done]);
        await assertStageAlive();
      }
    };
    try {
      if (this.channel === channel) this.channelRequests++;
      await writeSync({ type: 'request', id, method: 'stage', params: { record,
        files: files.map(file => ({ name: file.name, size: Buffer.isBuffer(file.bytes) ? file.bytes.length : Buffer.byteLength(file.bytes) })) } });
      for (let index = 0; index < files.length; index++) {
        const bytes = Buffer.isBuffer(files[index].bytes) ? files[index].bytes as Buffer : Buffer.from(files[index].bytes);
        for (let offset = 0; offset < bytes.length; offset += chunkSize)
          await enqueueChunk({ type: 'chunk', id, index, offset }, bytes.subarray(offset, offset + chunkSize));
      }
      if (inFlight.size > 0) {
        await Promise.race([Promise.all([...inFlight]), operation.done]);
      }
      await assertStageAlive();
      finishSent = true;
      await writeSync({ type: 'finish', id });
      const result = await operation.done;
      if (typeof result?.stage_id !== 'string' || !result.stage_id) throw protocolError();
      if (!this.ownsChannel(channel) || this.closed) throw disconnected(false);
      this.stages.set(result.stage_id, channel);
      return result;
    } catch (error) {
      operation.task.finish(error instanceof Error ? error : protocolError());
      // Discard is scoped to this connection/request and never admits a turn.
      if (this.ownsChannel(channel) && this.helloFor(channel))
        void this.call(channel, 'discard', { request_id: id }).catch(() => {});
      throw error;
    }
  }

  private sendUnsubscribe(channel: ClientChannel, subscription: string) {
    if (this.ownsChannel(channel) && this.helloFor(channel))
      void this.call(channel, 'unsubscribe', { subscription }).catch(() => {});
  }
  subscribe(id: string, handlers: RemoteControlSubscription): () => void {
    if (this.subscriptions.has(id)) throw new Error('Cloud control subscription already registered.');
    this.subscriptions.set(id, handlers);
    if (this.channel) this.subscriptionChannels.set(id, this.channel);
    this.lastActivityWallAt = Date.now();
    return () => {
      if (this.subscriptions.get(id) !== handlers) return;
      const target = this.subscriptionChannels.get(id) ?? this.channel;
      this.subscriptions.delete(id);
      this.subscriptionChannels.delete(id);
      if (target) this.sendUnsubscribe(target, id);
    };
  }

  /** Simulates/retires only the expendable transport; owned workers survive. */
  disconnect(): void {
    this.openingAbort?.abort();
    for (const draining of [...this.drainingChannels]) this.retireDrainingChannel(draining, disconnected(), false);
    if (this.channel) this.lose(this.channel);
  }
  /** Permanently release this client. No worker stop RPC is issued. */
  close(): void {
    if (this.closed) return;
    this.closed = true; this.disconnect();
    this.stages.clear(); this.subscriptions.clear(); this.subscriptionChannels.clear();
    this.disconnectedListeners.clear(); this.timingListeners.clear(); this.diagnosticListeners.clear();
  }
}
