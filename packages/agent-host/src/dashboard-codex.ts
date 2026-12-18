import { createHash } from 'node:crypto';
import { SpeedSamples } from './dashboard-speed-samples.ts';
import { CodexRolloutBreakdownTracker } from './context-breakdown-parsers.ts';
import { dashboardUpdateSchema } from '../../contracts/src/dashboard.ts';
import type {
  DashboardContext,
  DashboardQuota,
  DashboardSpeed,
  DashboardUpdate,
  DashboardUsageEntry,
} from '../../contracts/src/dashboard.ts';

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ObjectValue)
    : undefined;
const count = (value: unknown): number | null =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER
    ? value
    : null;
const text = (value: unknown, max = 200): string | undefined =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  !/[\u0000-\u001f]/.test(value)
    ? value
    : undefined;
const unavailableContext = (
  reason: DashboardContext['reason'] = 'not_reported',
): DashboardContext => ({
  used_tokens: null,
  window_tokens: null,
  used_percent: null,
  quality: 'unavailable',
  reason,
});
const unavailableSpeed = (
  phase: DashboardSpeed['phase'],
  output: number | null = null,
): DashboardSpeed => ({
  tokens_per_second: null,
  output_tokens: output,
  duration_ms: null,
  quality: 'unavailable',
  phase,
  basis: 'generation',
});

/** Email, login tokens, and native configuration paths never form an account key. */
function accountKey(account: ObjectValue): string | undefined {
  const id = text(account.accountId ?? account.chatgptAccountId ?? account.id, 160);
  if (
    !id ||
    !/^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|(?:acct|account|user)[_-][a-z0-9_-]+)$/i.test(
      id,
    )
  )
    return undefined;
  const workspaceValue = text(account.workspaceId, 160);
  const workspace =
    workspaceValue &&
    /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|(?:ws|workspace)[_-][a-z0-9_-]+)$/i.test(
      workspaceValue,
    )
      ? workspaceValue
      : undefined;
  return (
    'codex:' +
    createHash('sha256')
      .update(JSON.stringify([id, workspace ?? null]))
      .digest('hex')
  );
}

function quotaWindows(value: unknown): DashboardQuota['windows'] {
  const response = object(value);
  if (!response) return [];
  const byId = object(response.rateLimitsByLimitId);
  const buckets: Array<[string, unknown]> = byId
    ? Object.entries(byId)
    : [['codex', response.rateLimits ?? response]];
  const windows: DashboardQuota['windows'] = [];
  for (const [key, value] of buckets.slice(0, 20)) {
    const bucket = object(value);
    if (!bucket) continue;
    const id = text(bucket.limitId, 80) ?? text(key, 80);
    if (!id) continue;
    for (const name of ['primary', 'secondary']) {
      const window = object(bucket[name]);
      if (!window) continue;
      const percent = count(window.usedPercent);
      const minutes = count(window.windowDurationMins);
      const reset = count(window.resetsAt);
      const resetMs = reset === null ? NaN : reset * 1000;
      const resetDate = new Date(resetMs);
      const bucketLabel = text(bucket.limitName, 70);
      // `scope` is capped at 60 by the dashboard contract. Keep a longer bucket
      // name in the row label, but never let it invalidate the whole quota sample.
      const bucketScope = bucketLabel && bucketLabel.length <= 60 ? bucketLabel : undefined;
      const period = minutes !== null && minutes > 0
        ? minutes === 10080 ? '每周' : minutes % 1440 === 0 ? `${minutes / 1440} 天`
          : minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`
        : name === 'primary' ? '主要限额' : '次要限额';
      windows.push({
        id: id + ':' + name,
        ...(bucketLabel
          ? { label: `${bucketLabel} · ${period}` }
          : minutes !== null && minutes > 0
            ? { label: period }
            : {}),
        ...(bucketScope ? { scope: bucketScope } : {}),
        used_percent: percent !== null && percent <= 100 ? percent : null,
        unit: 'percent',
        window_minutes: minutes !== null && minutes > 0 ? minutes : null,
        resets_at: Number.isFinite(resetDate.getTime()) ? resetDate.toISOString() : null,
      });
      if (windows.length === 20) return windows;
    }
  }
  return windows;
}

interface OutputInterval {
  complete: boolean;
  hasText: boolean;
  startedAtMs?: number;
  completedAtMs?: number;
  firstDelta?: number;
  lastDelta?: number;
  deltaCount: number;
}
interface ResponseSegment {
  disqualified: boolean;
  itemIds: Set<string>;
  output: Map<string, OutputInterval>;
  /** Client-executed tool items of this response and the native time each one was dispatched. */
  tools: Map<string, number | undefined>;
  /** A dynamic-tool request was seen; its item must also be seen with a native start time. */
  toolRequest: boolean;
  reasoning: Map<string, { startedAtMs?: number; completedAtMs?: number }>;
  usageSignature?: string;
  visibleOutput: number | null;
  measured?: boolean;
}
interface Generation {
  id: string;
  complete: boolean;
  completedAt?: number;
  segment: ResponseSegment;
  seenItems: Set<string>;
  seenUsage: Set<string>;
  outputTokens: number;
  durationMs: number;
}
const responseSegment = (): ResponseSegment => ({
  disqualified: false, itemIds: new Set(), output: new Map(), tools: new Map(), toolRequest: false,
  reasoning: new Map(), visibleOutput: null,
});

/** Tools that Crossnode or Codex execute locally. Their item starts once the model has finished
 * writing the call, so the start time closes the generation span. Server-side tools such as web
 * search run inside the response and keep it unmeasurable. */
const CLIENT_TOOL_ITEMS = new Set([
  'commandExecution', 'dynamicToolCall', 'mcpToolCall', 'fileChange', 'collabAgentToolCall',
]);

const outputInterval = (): OutputInterval => ({ complete: false, hasText: false, deltaCount: 0 });
const timestamp = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** Combine text-item intervals in one clock domain. Gaps are not text generation;
 * concurrent delivery of more than one item must not count the same time twice. */
function streamDuration(items: OutputInterval[]): number {
  if (!items.length || items.some(item => !item.hasText)) return 0;
  const native = items.every(item => item.startedAtMs !== undefined && item.completedAtMs !== undefined &&
    item.completedAtMs > item.startedAtMs);
  if (!native && items.some(item => item.deltaCount < 2 || item.lastDelta! <= item.firstDelta!)) return 0;
  const spans = items.map(item => native
    ? [item.startedAtMs!, item.completedAtMs!] as const
    : [item.firstDelta!, item.lastDelta!] as const).sort(([a], [b]) => a - b);
  let duration = 0, end = -Infinity;
  for (const [left, right] of spans) {
    duration += Math.max(0, right - Math.max(left, end));
    end = Math.max(end, right);
  }
  return duration;
}

/**
 * A response that calls tools: its non-reasoning output is commentary text plus tool arguments,
 * generated from the end of hidden reasoning (or the first text token) until the last tool is
 * dispatched. Tool execution and the token accounting that trails it are not generation time.
 * Every boundary must use the native clock; a bare tool call without reasoning or text has no
 * observable first token and stays unmeasured.
 */
function toolResponseDuration(segment: ResponseSegment): number {
  const tools = [...segment.tools.values()];
  if (!tools.length || tools.some(start => start === undefined)) return 0;
  const texts = [...segment.output.values()];
  if (texts.some(item => !item.hasText || item.startedAtMs === undefined || item.completedAtMs === undefined ||
    item.completedAtMs < item.startedAtMs)) return 0;
  const reasoning = [...segment.reasoning.values()];
  if (reasoning.some(item => item.startedAtMs === undefined || item.completedAtMs === undefined)) return 0;
  const toolStarts = tools as number[];
  const firstVisible = Math.min(...toolStarts, ...texts.map(item => item.startedAtMs!));
  // Reasoning that resumes after visible output would sit inside the span while its tokens are excluded.
  if (reasoning.some(item => item.startedAtMs! > firstVisible || item.completedAtMs! > firstVisible)) return 0;
  const start = reasoning.length
    ? Math.max(...reasoning.map(item => item.completedAtMs!))
    : texts.length ? Math.min(...texts.map(item => item.startedAtMs!)) : undefined;
  if (start === undefined) return 0;
  const end = Math.max(...toolStarts, ...texts.map(item => item.completedAtMs!));
  return Math.max(0, end - start);
}

export interface CodexDynamicToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
  deferLoading?: boolean;
}

export interface CodexDashboardOptions {
  emit: (update: DashboardUpdate) => void;
  rpc?: (method: string, params: unknown) => Promise<unknown>;
  now?: () => number;
  refreshIntervalMs?: number;
  codexHome?: string;
  dynamicTools?: ReadonlyArray<CodexDynamicToolDescriptor>;
}

/** A best-effort numerical side channel; it never sends a prompt or throws into the runtime. */
export class CodexDashboardCollector {
  private readonly options: CodexDashboardOptions;
  private readonly now: () => number;
  private readonly refreshIntervalMs: number;
  private readonly rolloutTracker = new CodexRolloutBreakdownTracker();
  private codexHome?: string;
  private timer?: ReturnType<typeof setInterval>;
  private started = false;
  private disposed = false;
  private sessionId?: string;
  private model?: string;
  private auth: 'unknown' | 'chatgpt' | 'unsupported_auth' | 'unsupported_provider' = 'unknown';
  private account?: string;
  private authRevision = 0;
  private quotaRevision = 0;
  private refreshing?: Promise<void>;
  private refreshAgain = false;
  private lastRefresh = -Infinity;
  private quotaById = new Map<string, unknown>();
  private pendingUsage: ObjectValue[] = [];
  private generation?: Generation;
  private samples = new SpeedSamples();
  private awaitingTurn = false;
  private seenTurns = new Set<string>();
  private seenUsageKeys = new Set<string>();
  private lastContext?: DashboardContext;
  private lastContextThreadId?: string;
  private lastBreakdownKey?: string;
  private breakdownRefreshing = false;
  private breakdownRefreshAgain = false;

  constructor(options: CodexDashboardOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.refreshIntervalMs = Math.max(1000, options.refreshIntervalMs ?? 60_000);
    this.codexHome =
      typeof options.codexHome === 'string' && options.codexHome.trim()
        ? options.codexHome
        : undefined;
    if (options.dynamicTools) {
      this.rolloutTracker.setDynamicTools(options.dynamicTools);
    }
  }

  setCodexHome(home: string | undefined): void {
    this.codexHome = typeof home === 'string' && home.trim() ? home : undefined;
  }

  setDynamicTools(tools: ReadonlyArray<CodexDynamicToolDescriptor>): void {
    this.rolloutTracker.setDynamicTools(tools);
  }

  start(sessionId: string, model?: string): void {
    if (this.disposed || this.started) return;
    this.started = true;
    this.sessionId = text(sessionId);
    this.model = text(model);
    this.rolloutTracker.reset(this.sessionId);
    this.lastContext = undefined;
    this.lastContextThreadId = undefined;
    this.lastBreakdownKey = undefined;
    this.publish({ context: unavailableContext(), speed: unavailableSpeed('idle') });
    const buffered = this.pendingUsage;
    this.pendingUsage = [];
    for (const message of buffered) this.observe(message);
    if (this.options.rpc) {
      this.timer = setInterval(() => void this.refresh(), this.refreshIntervalMs);
      this.timer.unref();
      void this.refresh();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.pendingUsage = [];
    this.quotaById.clear();
    this.generation = undefined;
    this.seenTurns.clear();
    this.seenUsageKeys.clear();
    this.lastContext = undefined;
    this.lastContextThreadId = undefined;
    this.lastBreakdownKey = undefined;
    this.breakdownRefreshAgain = false;
  }

  /** Called synchronously before dispatch, while the worker switches command ownership. */
  beginTurn(model?: string): void {
    if (this.disposed) return;
    this.awaitingTurn = true;
    this.generation = undefined;
    this.lastContext = undefined;
    this.lastContextThreadId = undefined;
    this.lastBreakdownKey = undefined;
    this.setModel(model);
    this.publish({ context: unavailableContext(), speed: unavailableSpeed('streaming') });
  }

  private scheduleBreakdownRefresh(): void {
    if (this.disposed || !this.codexHome || !this.sessionId) return;
    if (this.breakdownRefreshing) {
      this.breakdownRefreshAgain = true;
      return;
    }
    this.breakdownRefreshing = true;
    void (async () => {
      try {
        while (!this.disposed) {
          this.breakdownRefreshAgain = false;
          const codexHome = this.codexHome;
          const threadId = this.sessionId;
          if (!codexHome || !threadId) break;
          const breakdown = await this.rolloutTracker.refresh(codexHome, threadId);
          if (
            !this.disposed &&
            breakdown &&
            this.sessionId === threadId &&
            this.lastContext &&
            this.lastContext.used_tokens !== null &&
            this.lastContextThreadId === threadId
          ) {
            const key = JSON.stringify(breakdown);
            if (key !== this.lastBreakdownKey) {
              this.lastBreakdownKey = key;
              this.publish({ context: { ...this.lastContext, breakdown } });
            }
          }
          if (!this.breakdownRefreshAgain) break;
        }
      } catch {
        /* Rollout parsing is best-effort and must never interrupt the runtime. */
      } finally {
        this.breakdownRefreshing = false;
        if (this.breakdownRefreshAgain && !this.disposed) {
          this.breakdownRefreshAgain = false;
          this.scheduleBreakdownRefresh();
        }
      }
    })();
  }

  private publish(fields: Pick<DashboardUpdate, 'context' | 'speed' | 'quota' | 'usage'>): void {
    if (this.disposed) return;
    if (fields.speed) fields = { ...fields, speed: this.samples.attach(fields.speed) };
    const parsed = dashboardUpdateSchema.safeParse({
      version: 1,
      provider: 'codex',
      observed_at: new Date(this.now()).toISOString(),
      ...(this.sessionId ? { native_session_id: this.sessionId } : {}),
      ...(this.model ? { model: this.model } : {}),
      ...fields,
    });
    if (!parsed.success) return;
    try {
      this.options.emit(parsed.data);
    } catch {
      /* Observability cannot interrupt a turn. */
    }
  }

  private publishQuota(reason?: DashboardQuota['reason']): void {
    const windows = reason
      ? []
      : quotaWindows({ rateLimitsByLimitId: Object.fromEntries(this.quotaById) });
    this.publish({
      quota: {
        status: reason === 'read_failed' ? 'error' : windows.length ? 'available' : 'unavailable',
        provider_label: this.auth === 'unsupported_provider' ? 'Codex · 自定义渠道' : 'Codex',
        ...(this.account ? { account_key: this.account } : {}),
        windows,
        ...(!windows.length ? { reason: reason ?? 'not_reported' } : {}),
      },
    });
  }

  private acceptQuota(value: unknown, replace: boolean): void {
    const response = object(value);
    if (replace) this.quotaById.clear();
    if (!response) {
      if (replace) this.publishQuota('not_reported');
      return;
    }
    const byId = object(response.rateLimitsByLimitId);
    if (byId) {
      for (const [key, value] of Object.entries(byId).slice(0, 20)) {
        const bucket = object(value);
        const id = text(bucket?.limitId, 80) ?? text(key, 80);
        if (id && bucket) this.quotaById.set(id, bucket);
      }
    } else {
      const bucket = object(response.rateLimits ?? response);
      if (bucket) this.quotaById.set(text(bucket.limitId, 80) ?? 'codex', bucket);
    }
    while (this.quotaById.size > 20) this.quotaById.delete(this.quotaById.keys().next().value!);
    if (this.auth === 'chatgpt') this.publishQuota();
  }

  /** Reuses the runtime RPC. Calls are throttled and never awaited by prompt startup. */
  refresh(force = false): Promise<void> {
    const rpc = this.options.rpc;
    if (!rpc || this.disposed || !this.sessionId) return Promise.resolve();
    if (this.refreshing) {
      if (force) this.refreshAgain = true;
      return this.refreshing;
    }
    if (!force && this.now() - this.lastRefresh < this.refreshIntervalMs) return Promise.resolve();
    this.lastRefresh = this.now();
    const revision = this.authRevision;
    const run = async () => {
      try {
        const response = object(await rpc('account/read', { refreshToken: false }));
        if (this.disposed || revision !== this.authRevision) return;
        const account = object(response?.account);
        this.account = account ? accountKey(account) : undefined;
        this.auth =
          response?.requiresOpenaiAuth === false
            ? 'unsupported_provider'
            : account?.type === 'chatgpt' || account?.type === 'chatgptAuthTokens'
              ? 'chatgpt'
              : account?.type === 'apiKey'
                ? 'unsupported_auth'
                : 'unknown';
        if (this.auth !== 'chatgpt') {
          this.quotaById.clear();
          this.publishQuota(this.auth === 'unknown' ? 'not_reported' : this.auth);
          return;
        }
        const quotaRevision = this.quotaRevision;
        const limits = await rpc('account/rateLimits/read', {});
        if (this.disposed || revision !== this.authRevision) return;
        if (quotaRevision !== this.quotaRevision) return;
        this.acceptQuota(limits, true);
      } catch {
        if (!this.disposed && revision === this.authRevision) this.publishQuota('read_failed');
      }
    };
    this.refreshing = run().finally(() => {
      this.refreshing = undefined;
      if (this.refreshAgain && !this.disposed) {
        this.refreshAgain = false;
        void this.refresh(true);
      }
    });
    return this.refreshing;
  }

  private setModel(value: unknown): boolean {
    const model = text(value);
    if (!model || model === this.model) return false;
    this.model = model;
    this.samples = new SpeedSamples();
    if (this.generation) {
      this.generation.outputTokens = 0;
      this.generation.durationMs = 0;
      this.generation.segment = responseSegment();
    }
    return true;
  }

  /** Do not commit a provisional sample to persistent history. The next
   * response boundary or the terminal item summary settles this response. */
  private settleResponse(g: Generation): void {
    const segment = g.segment;
    if (segment.measured || !segment.usageSignature || segment.disqualified ||
      segment.visibleOutput === null || segment.visibleOutput <= 0) return;
    const intervals = [...segment.output.values()];
    if (!g.complete && intervals.some(item => !item.complete)) return;
    if (segment.toolRequest && !segment.tools.size) return;
    const duration = segment.tools.size ? toolResponseDuration(segment) : streamDuration(intervals);
    if (duration < 100) return;
    this.samples.add(segment.visibleOutput, duration, this.now());
    segment.measured = true;
    g.outputTokens += segment.visibleOutput;
    g.durationMs += duration;
  }

  private nextResponse(g: Generation): void {
    this.settleResponse(g);
    g.segment = responseSegment();
  }

  private speed(): DashboardSpeed {
    const g = this.generation;
    if (!g) return unavailableSpeed('idle');
    const phase = g.complete ? 'complete' : g.segment.usageSignature ? 'idle' : 'streaming';
    if (!g.durationMs) return unavailableSpeed(phase);
    return {
      tokens_per_second: (g.outputTokens * 1000) / g.durationMs,
      output_tokens: g.outputTokens,
      duration_ms: g.durationMs,
      quality: 'estimated',
      phase,
      basis: 'generation',
    };
  }

  observe(value: unknown, arrivalMs = this.now()): void {
    if (this.disposed) return;
    const message = object(value);
    const params = object(message?.params);
    if (!message || typeof message.method !== 'string' || !params) return;
    const method = message.method;
    if (method === 'account/updated') {
      this.authRevision++;
      this.auth = 'unknown';
      this.account = undefined;
      this.quotaById.clear();
      this.publishQuota('not_reported');
      void this.refresh(true);
      return;
    }
    if (method === 'account/rateLimits/updated') {
      if (this.auth === 'chatgpt') {
        this.quotaRevision++;
        this.acceptQuota(params, false);
      }
      return;
    }
    if (!this.sessionId) {
      if (['thread/tokenUsage/updated', 'model/rerouted', 'thread/compacted'].includes(method)) {
        this.pendingUsage.push(message);
        if (this.pendingUsage.length > 20) this.pendingUsage.shift();
      }
      return;
    }
    if (params.threadId !== this.sessionId) return;
    if (method === 'thread/settings/updated') {
      const g = this.generation;
      const partial = g && g.segment.itemIds.size > 0 && !g.segment.usageSignature;
      if (this.setModel(object(params.threadSettings)?.model)) {
        if (g?.complete) {
          this.generation = undefined;
          this.awaitingTurn = true;
        } else if (g && partial) g.segment.disqualified = true;
        this.lastContext = undefined;
        this.lastContextThreadId = undefined;
        this.lastBreakdownKey = undefined;
        this.publish({ context: unavailableContext('model_changed'), speed: this.speed() });
      }
      return;
    }
    // Final usage can trail completion, but must not be paired indefinitely.
    if (
      this.generation?.completedAt !== undefined &&
      this.now() - this.generation.completedAt > 120_000
    )
      this.generation = undefined;
    const turn = object(params.turn);
    const item = object(params.item);
    if (method === 'turn/started') {
      const id = text(turn?.id);
      if (id && !this.seenTurns.has(id)) {
        this.seenTurns.add(id);
        if (this.seenTurns.size > 64) this.seenTurns.delete(this.seenTurns.values().next().value!);
        this.awaitingTurn = false;
        this.generation = {
          id,
          complete: false,
          segment: responseSegment(),
          seenItems: new Set(),
          seenUsage: new Set(),
          outputTokens: 0,
          durationMs: 0,
        };
        this.publish({ speed: this.speed() });
      }
      return;
    }
    // A prior native response can report its usage after the next local command
    // was accepted. Until a new native turn is bound, only account data is safe.
    if (this.awaitingTurn) return;
    const g = this.generation;
    const turnId = text(params.turnId ?? turn?.id);
    if (g && turnId && turnId !== g.id) return;
    if (method === 'model/rerouted') {
      const hadItems = !!g?.segment.itemIds.size;
      this.setModel(params.toModel);
      if (g && hadItems) g.segment.disqualified = true;
      this.lastContext = undefined;
      this.lastContextThreadId = undefined;
      this.lastBreakdownKey = undefined;
      this.publish({ context: unavailableContext('model_changed'), speed: this.speed() });
      return;
    }
    if (method === 'thread/compacted' || item?.type === 'contextCompaction') {
      if (g) g.segment.disqualified = true;
      this.rolloutTracker.onCompacted();
      this.lastContext = undefined;
      this.lastContextThreadId = undefined;
      this.lastBreakdownKey = undefined;
      this.publish({ context: unavailableContext('compacting'), speed: this.speed() });
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      const usage = object(params.tokenUsage);
      const last = object(usage?.last);
      const total = object(usage?.total);
      const fields = [
        'totalTokens', 'inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens',
        'outputTokens', 'reasoningOutputTokens',
      ];
      const signature = JSON.stringify(fields.flatMap(key => [last?.[key] ?? null, total?.[key] ?? null]));
      // A duplicate may arrive after another response has started. It must not
      // settle that response or replace its newer context reading.
      if (g?.seenUsage.has(signature)) return;
      const used = count(last?.totalTokens);
      const window = count(usage?.modelContextWindow);
      const capacity = window !== null && window > 0 ? window : null;
      const baseContext: DashboardContext = {
        used_tokens: used,
        window_tokens: capacity,
        used_percent:
          used !== null && capacity !== null ? Math.min(100, (used / capacity) * 100) : null,
        quality: used === null ? 'unavailable' : 'reported',
        ...(used === null ? { reason: 'not_reported' as const } : {}),
      };
      let context: DashboardContext = baseContext;
      if (used !== null) {
        const cachedBreakdown = this.rolloutTracker.currentBreakdown();
        this.lastContext = baseContext;
        this.lastContextThreadId = this.sessionId;
        if (cachedBreakdown) {
          context = { ...baseContext, breakdown: cachedBreakdown };
          this.lastBreakdownKey = JSON.stringify(cachedBreakdown);
        } else {
          this.lastBreakdownKey = undefined;
        }
      } else {
        this.lastContext = undefined;
        this.lastContextThreadId = undefined;
        this.lastBreakdownKey = undefined;
      }
      if (g && turnId === g.id && last) {
        const output = count(last.outputTokens);
        const reasoning = count(last.reasoningOutputTokens);
        // A new accounting update without new output is not another measurement
        // of the old text. A later item opens its own response segment as well.
        if (g.segment.usageSignature) this.nextResponse(g);
        g.seenUsage.add(signature);
        g.segment.usageSignature = signature;
        g.segment.visibleOutput =
          output !== null && reasoning !== null && reasoning <= output ? output - reasoning : null;
        if (g.complete) this.settleResponse(g);
      } else if (g) g.segment.disqualified = true;
      let usageEntry: DashboardUsageEntry | undefined;
      if (last) {
        const rawInput = count(last.inputTokens);
        const cachedInput = count(last.cachedInputTokens) ?? 0;
        const cacheWrite = count(last.cacheWriteInputTokens) ?? 0;
        const rawOutput = count(last.outputTokens);
        const reasoning = count(last.reasoningOutputTokens) ?? 0;
        const rawTotal = count(last.totalTokens);
        if (rawInput !== null || rawOutput !== null || rawTotal !== null) {
          const input = rawInput !== null ? Math.max(0, rawInput - cachedInput - cacheWrite) : 0;
          const output = rawOutput ?? 0;
          const sum = input + cachedInput + cacheWrite + output;
          const totalTokens = rawTotal !== null && rawTotal >= sum ? rawTotal : sum;
          const entryKey =
            'codex:' +
            createHash('sha256')
              .update((turnId ?? '') + ':' + signature)
              .digest('hex')
              .slice(0, 24);
          if (totalTokens > 0 && !this.seenUsageKeys.has(entryKey)) {
            if (this.seenUsageKeys.size >= 512)
              this.seenUsageKeys.delete(this.seenUsageKeys.values().next().value!);
            this.seenUsageKeys.add(entryKey);
            usageEntry = {
              entry_key: entryKey,
              ...(this.model ? { model: this.model } : {}),
              input_tokens: input,
              cache_read_tokens: cachedInput,
              cache_write_tokens: cacheWrite,
              output_tokens: output,
              reasoning_tokens: rawOutput !== null ? Math.min(reasoning, rawOutput) : reasoning,
              total_tokens: totalTokens,
              calls: 1,
            };
          }
        }
      }
      this.publish({
        context,
        ...(g ? { speed: this.speed() } : {}),
        ...(usageEntry ? { usage: { entries: [usageEntry] } } : {}),
      });
      if (used !== null) {
        this.scheduleBreakdownRefresh();
      }
      return;
    }
    if (!g) return;
    // Background child lifecycle metadata contains no parent-model output or
    // tool arguments. It can arrive between any two notifications of a response.
    if (item?.type === 'subAgentActivity' && (method === 'item/started' || method === 'item/completed')) return;
    if (turnId !== g.id) {
      if (!turnId && method.startsWith('item/')) {
        g.segment.disqualified = true;
        this.publish({ speed: this.speed() });
      }
      return;
    }
    const itemId = text(item?.id ?? params.itemId ?? params.callId);
    // Progress, output and approval notifications of a dispatched tool arrive while it runs,
    // after the model finished generating; they neither open nor invalidate a response.
    if (method.startsWith('item/') && method !== 'item/started' && method !== 'item/completed' &&
      method !== 'item/tool/call' && itemId && g.segment.tools.has(itemId)) return;
    if (method.startsWith('item/')) {
      // Late completion/delta notifications still belong to their original segment.
      if (itemId && g.seenItems.has(itemId) && !g.segment.itemIds.has(itemId)) return;
      const starts = method === 'item/started' || method === 'item/agentMessage/delta' ||
        method === 'item/tool/call' || method.startsWith('item/reasoning/');
      if (g.segment.usageSignature && starts && (!itemId || !g.segment.itemIds.has(itemId)))
        this.nextResponse(g);
      if (itemId) {
        g.seenItems.add(itemId);
        g.segment.itemIds.add(itemId);
      }
    }
    const segment = g.segment;
    if (method === 'item/agentMessage/delta') {
      const id = itemId;
      if (!id || typeof params.delta !== 'string') {
        segment.disqualified = true;
        return;
      }
      const interval = segment.output.get(id) ?? outputInterval();
      segment.output.set(id, interval);
      if (params.delta.length && !interval.complete) {
        interval.hasText = true;
        interval.firstDelta ??= arrivalMs;
        interval.lastDelta = arrivalMs;
        interval.deltaCount++;
      }
      return;
    }
    if (method === 'turn/completed') {
      g.complete = true;
      g.completedAt = this.now();
      if (turn?.status !== 'completed') segment.disqualified = true;
      if (Array.isArray(turn?.items)) {
        for (const value of turn.items) {
          const completed = object(value);
          const interval = completed?.type === 'agentMessage' && segment.output.get(String(completed.id));
          if (interval && completed) {
            interval.startedAtMs = timestamp(completed.startedAtMs) ?? interval.startedAtMs;
            interval.completedAtMs = timestamp(completed.completedAtMs) ?? interval.completedAtMs;
            interval.hasText ||= typeof completed.text === 'string' && completed.text.length > 0;
          }
          if (!g.seenItems.has(String(completed?.id)) &&
            !['userMessage', 'reasoning', 'subAgentActivity'].includes(String(completed?.type)))
            segment.disqualified = true;
        }
      }
      this.settleResponse(g);
      this.publish({ speed: this.speed() });
      this.scheduleBreakdownRefresh();
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      if (item?.type === 'agentMessage') {
        const id = text(item.id);
        if (!id) segment.disqualified = true;
        else {
          const interval = segment.output.get(id) ?? outputInterval();
          interval.startedAtMs ??= timestamp(item.startedAtMs) ??
            (method === 'item/started' ? timestamp(params.startedAtMs) : undefined);
          if (method === 'item/completed') {
            interval.complete = true;
            interval.completedAtMs ??= timestamp(item.completedAtMs) ?? timestamp(params.completedAtMs);
            interval.hasText ||= typeof item.text === 'string' && item.text.length > 0;
          }
          segment.output.set(id, interval);
          if (g.complete) this.settleResponse(g);
        }
      } else if (item?.type === 'reasoning') {
        const id = text(item.id);
        if (id) {
          const span = segment.reasoning.get(id) ?? {};
          span.startedAtMs ??= timestamp(item.startedAtMs) ?? timestamp(params.startedAtMs);
          if (method === 'item/completed')
            span.completedAtMs ??= timestamp(item.completedAtMs) ?? timestamp(params.completedAtMs);
          segment.reasoning.set(id, span);
        }
      } else if (CLIENT_TOOL_ITEMS.has(String(item?.type))) {
        const id = text(item?.id);
        if (!id) segment.disqualified = true;
        else segment.tools.set(id, segment.tools.get(id) ??
          timestamp(item?.startedAtMs) ?? (method === 'item/started' ? timestamp(params.startedAtMs) : undefined));
      } else if (item?.type !== 'userMessage') segment.disqualified = true;
    } else if (method === 'item/tool/call') {
      // The request for a dynamic tool; the matching dynamicToolCall item carries its time.
      segment.toolRequest = true;
    } else if (method.startsWith('item/') && !method.startsWith('item/reasoning/')) {
      segment.disqualified = true;
    }
    if (segment.disqualified || method === 'item/started' || method === 'item/completed')
      this.publish({ speed: this.speed() });
  }
}

// Shared by the standalone, prompt-free quota reader.
export { accountKey as codexQuotaAccountKey, quotaWindows as codexQuotaWindows };
