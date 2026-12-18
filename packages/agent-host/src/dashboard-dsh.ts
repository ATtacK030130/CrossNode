import type {
  DashboardContext,
  DashboardQuota,
  DashboardUpdate,
  DashboardUsageEntry,
} from '../../contracts/src/dashboard.ts';
import {
  TurnMessageAccumulator,
  estimateContextPayloadTokens,
} from './context-breakdown-parsers.ts';
import { SpeedSamples } from './dashboard-speed-samples.ts';

const object = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER;
const positive = (value: unknown): value is number => count(value) && value > 0;

/** Numeric projection only; never forwards a prompt, a tool schema, or credentials. */
export function dshContextSnapshot(value: unknown): DashboardContext | undefined {
  if (!object(value)) return;
  const used = count(value.used_tokens) ? value.used_tokens : null;
  const window = positive(value.window_tokens) ? value.window_tokens : null;
  return {
    used_tokens: used,
    window_tokens: window,
    used_percent: used !== null && window !== null ? Math.min(100, (used / window) * 100) : null,
    quality:
      used === null ? 'unavailable' : value.quality === 'reported' ? 'reported' : 'estimated',
    ...(used === null
      ? ({ reason: value.reason === 'compacting' ? 'compacting' : 'not_reported' } as const)
      : {}),
  };
}

/** Reads an attempt's native timestamps and accounting, never counts chunks as tokens. */
export function dshAttemptReading(
  event: unknown,
): { output: number; duration: number } | undefined {
  if (!object(event) || !object(event.data) || !Array.isArray(event.data.stream)) return;
  let first: number | undefined, end: number | undefined;
  let usage: Record<string, any> | undefined = object(event.data.usage)
    ? event.data.usage
    : undefined;
  for (const row of event.data.stream) {
    if (!object(row)) continue;
    if (
      ['text-chunks', 'reasoning-chunks', 'tool-call-chunks'].includes(row.type) &&
      count(row.time0)
    ) {
      first = first === undefined ? row.time0 : Math.min(first, row.time0);
    }
    // Current DSH packs deltas, while older compatible versions keep timed chunks.
    const chunk = object(row.chunk) ? row.chunk : undefined;
    if (!chunk || !count(row.time)) continue;
    if (['text-delta', 'reasoning-delta', 'tool-call-delta'].includes(chunk.type)) {
      first = first === undefined ? row.time : Math.min(first, row.time);
    }
    if (chunk.type === 'usage' && object(chunk.usage)) usage = chunk.usage;
    if (chunk.type === 'finish') end = row.time;
  }
  if (
    first === undefined ||
    end === undefined ||
    !usage ||
    !count(usage.outputTokens) ||
    end <= first
  )
    return;
  return { output: usage.outputTokens, duration: end - first };
}

export function dshUsageEntry(
  event: unknown,
  entryKey: string,
  model?: string,
): DashboardUsageEntry | undefined {
  if (!object(event) || !object(event.data)) return;
  let usage: Record<string, any> | undefined = object(event.data.usage)
    ? event.data.usage
    : undefined;
  if (!usage && Array.isArray(event.data.stream)) {
    for (const row of event.data.stream) {
      if (!object(row)) continue;
      const chunk = object(row.chunk) ? row.chunk : undefined;
      if (chunk?.type === 'usage' && object(chunk.usage)) usage = chunk.usage;
    }
  }
  if (!usage) return;
  const input = count(usage.inputTokens) ? usage.inputTokens : 0;
  const cacheRead = count(usage.cacheReadTokens) ? usage.cacheReadTokens : 0;
  const cacheWrite = count(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0;
  const output = count(usage.outputTokens) ? usage.outputTokens : 0;
  const reasoning = count(usage.reasoningTokens) ? Math.min(usage.reasoningTokens, output || usage.reasoningTokens) : 0;
  const sum = input + cacheRead + cacheWrite + output;
  const total = count(usage.totalTokens) && usage.totalTokens >= sum ? usage.totalTokens : sum;
  if (!count(total) || total <= 0) return;
  return {
    entry_key: entryKey.slice(0, 160),
    ...(model && model.length <= 200 ? { model } : {}),
    input_tokens: input,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    output_tokens: output,
    reasoning_tokens: reasoning,
    total_tokens: total,
    calls: 1,
  };
}

export class DshDashboardCollector {
  private sessionId?: string;
  private model?: string;
  private window: number | null = null;
  private seq = -1;
  private nativeTurn?: number;
  private output = 0;
  private duration = 0;
  private incomplete = false;
  private finished = false;
  private hasProjection = false;
  private closed = false;
  private contextTimer?: ReturnType<typeof setTimeout>;
  private pendingContext?: DashboardContext;
  private lastContextAt = 0;
  private speedPhase?: string;
  private samples = new SpeedSamples();
  private messageAcc = new TurnMessageAccumulator();
  private seenToolCallIds = new Set<string>();
  private turnUsage: DashboardUsageEntry[] = [];
  private usageSeq = 0;
  private emit: (update: DashboardUpdate) => void;
  constructor(emit: (update: DashboardUpdate) => void, model?: string) {
    this.emit = emit;
    this.model = model;
  }
  private publish(
    fields: Pick<DashboardUpdate, 'context' | 'speed' | 'quota' | 'usage'>,
    force = false,
    observedAt?: string,
  ) {
    if (this.closed) return;
    if (fields.speed && fields.speed.phase !== 'complete') {
      // A repeated phase is still news when a model call finished in between.
      if (this.speedPhase === fields.speed.phase && !fields.context && !fields.quota && !fields.usage && !this.samples.unsent) return;
      this.speedPhase = fields.speed.phase;
    }
    if (fields.context) {
      clearTimeout(this.contextTimer);
      this.pendingContext = undefined;
      if (
        !force &&
        fields.context.quality !== 'unavailable' &&
        Date.now() - this.lastContextAt < 300
      ) {
        this.pendingContext = fields.context;
        this.contextTimer = setTimeout(
          () => {
            const context = this.pendingContext;
            this.pendingContext = undefined;
            if (context) this.publish({ context }, true);
          },
          300 - (Date.now() - this.lastContextAt),
        );
        this.contextTimer.unref?.();
        return;
      }
      this.lastContextAt = Date.now();
    }
    if (fields.speed) fields = { ...fields, speed: this.samples.attach(fields.speed) };
    try {
      this.emit({
        version: 1,
        provider: 'dsh',
        observed_at: observedAt ?? new Date().toISOString(),
        ...(this.sessionId ? { native_session_id: this.sessionId } : {}),
        ...(this.model ? { model: this.model } : {}),
        ...fields,
      });
    } catch {
      /* Metrics must never fail a model turn. */
    }
  }
  private resetBreakdown() {
    this.messageAcc.reset();
    this.seenToolCallIds.clear();
  }
  private recordToolCall(id: unknown, payload: unknown) {
    const callId = typeof id === 'string' && id ? id : undefined;
    if (callId) {
      if (this.seenToolCallIds.has(callId)) return;
      this.seenToolCallIds.add(callId);
    }
    this.messageAcc.addToolCallPayload(payload);
  }
  private accumulateUserMessage(data: Record<string, any>) {
    const raw =
      data.content ??
      data.text ??
      (object(data.message) && data.message.content !== undefined
        ? data.message.content
        : data.message);
    if (typeof raw === 'string') {
      this.messageAcc.addUserText(raw);
    } else if (raw !== undefined && raw !== null) {
      const est = estimateContextPayloadTokens(raw);
      this.messageAcc.addTokens('user_tokens', est.textTokens);
      this.messageAcc.addTokens('attachment_tokens', est.attachmentTokens);
    }
    if (Array.isArray(data.attachments) && data.attachments.length > 0) {
      this.messageAcc.addAttachmentCount(data.attachments.length);
    }
  }
  private accumulateAssistantMessage(data: Record<string, any>) {
    const content = data.content ?? (object(data.message) ? data.message.content : undefined);
    if (typeof content === 'string') {
      this.messageAcc.addAssistantText(content);
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (typeof block === 'string') {
          this.messageAcc.addAssistantText(block);
          continue;
        }
        if (!object(block)) continue;
        const blockType = typeof block.type === 'string' ? block.type : '';
        if (
          blockType === 'tool-call' ||
          blockType === 'tool_call' ||
          blockType === 'tool_use' ||
          blockType === 'toolCall' ||
          blockType === 'function_call'
        ) {
          const callId = block.id ?? block.toolCallId ?? block.callId ?? block.tool_call_id;
          this.recordToolCall(callId, {
            name: block.name ?? block.toolName,
            arguments: block.arguments ?? block.input ?? block.args,
          });
        } else if (blockType === 'reasoning' || blockType === 'thinking') {
          const text =
            typeof block.text === 'string'
              ? block.text
              : typeof block.thinking === 'string'
                ? block.thinking
                : typeof block.reasoning === 'string'
                  ? block.reasoning
                  : '';
          if (text) this.messageAcc.addAssistantText(text);
        } else if (typeof block.text === 'string') {
          this.messageAcc.addAssistantText(block.text);
        } else {
          const est = estimateContextPayloadTokens(block);
          this.messageAcc.addTokens('assistant_tokens', est.textTokens);
          this.messageAcc.addTokens('attachment_tokens', est.attachmentTokens);
        }
      }
    } else if (object(content)) {
      const est = estimateContextPayloadTokens(content);
      this.messageAcc.addTokens('assistant_tokens', est.textTokens);
      this.messageAcc.addTokens('attachment_tokens', est.attachmentTokens);
    } else if (typeof data.text === 'string') {
      this.messageAcc.addAssistantText(data.text);
    }
    if (typeof data.reasoning === 'string') this.messageAcc.addAssistantText(data.reasoning);
    if (typeof data.thinking === 'string') this.messageAcc.addAssistantText(data.thinking);
    const toolCalls = Array.isArray(data.toolCalls)
      ? data.toolCalls
      : Array.isArray(data.tool_calls)
        ? data.tool_calls
        : object(data.message) && Array.isArray(data.message.toolCalls)
          ? data.message.toolCalls
          : object(data.message) && Array.isArray(data.message.tool_calls)
            ? data.message.tool_calls
            : undefined;
    if (toolCalls) {
      for (const tc of toolCalls) {
        if (object(tc)) {
          const callId = tc.id ?? tc.toolCallId ?? tc.callId ?? tc.tool_call_id;
          this.recordToolCall(callId, tc.arguments ?? tc.input ?? tc.args ?? tc);
        } else {
          this.messageAcc.addToolCallPayload(tc);
        }
      }
    }
  }
  beginTurn(sessionId: string) {
    clearTimeout(this.contextTimer);
    this.pendingContext = undefined;
    if (this.sessionId && this.sessionId !== sessionId) this.resetBreakdown();
    this.sessionId = sessionId;
    this.nativeTurn = undefined;
    this.output = 0;
    this.duration = 0;
    this.incomplete = false;
    this.finished = false;
    this.speedPhase = undefined;
    this.turnUsage = [];
    this.publish({
      speed: {
        tokens_per_second: null,
        output_tokens: null,
        duration_ms: null,
        quality: 'unavailable',
        phase: 'streaming',
        basis: 'generation',
      },
    });
  }
  quota(value: DashboardQuota, observedAt?: string) {
    this.publish({ quota: value }, false, observedAt);
  }
  observe(message: Record<string, any>) {
    if (this.closed || message.params?.sessionId !== this.sessionId) return;
    if (message.method === 'crossnode/dashboardContext') {
      const snapshot = dshContextSnapshot(message.params.context);
      if (!snapshot) return;
      this.hasProjection = snapshot.used_tokens !== null;
      const breakdown = snapshot.used_tokens !== null ? this.messageAcc.toBreakdown() : undefined;
      const context = breakdown ? { ...snapshot, breakdown } : snapshot;
      this.publish({ context });
      return;
    }
    if (message.method !== 'session.event' || !object(message.params.event)) return;
    const event = message.params.event;
    if (Number.isSafeInteger(event.seq)) {
      if (event.seq <= this.seq) return;
      this.seq = event.seq;
    }
    const data = event.data;
    if (!object(data)) return;
    if (event.type === 'turn/start' && Number.isSafeInteger(data.turn) && data.turn >= 0) {
      this.nativeTurn = data.turn;
      return;
    }
    if (event.type === 'user/message') {
      this.accumulateUserMessage(data);
      return;
    }
    if (event.type === 'tool/result') {
      this.messageAcc.addToolResultPayload(data.output ?? data.result ?? data.content ?? data);
      return;
    }
    if (
      ['assistant/message', 'assistant/attempt', 'turn/end', 'step/start', 'tool/call'].includes(
        event.type,
      ) &&
      (this.nativeTurn === undefined || data.turn !== this.nativeTurn)
    )
      return;
    if (event.type === 'tool/call') {
      const callId = data.id ?? data.toolCallId ?? data.callId ?? data.tool_call_id;
      this.recordToolCall(callId, data.arguments ?? data.input ?? data.args ?? data);
    }
    if (event.type === 'tool/call' || event.type === 'step/start') {
      this.publish({
        speed: {
          tokens_per_second: null,
          output_tokens: null,
          duration_ms: null,
          quality: 'unavailable',
          phase: event.type === 'tool/call' ? 'idle' : 'streaming',
          basis: 'generation',
        },
      });
    }
    if (event.type === 'request/context') {
      const changed =
        typeof data.model === 'string' && this.model !== undefined && data.model !== this.model;
      if (typeof data.model === 'string' && data.model.length <= 200) this.model = data.model;
      this.window = positive(data.contextWindow) ? data.contextWindow : null;
      if (changed) {
        this.hasProjection = false;
        this.resetBreakdown();
        this.publish({
          context: {
            used_tokens: null,
            window_tokens: this.window,
            used_percent: null,
            quality: 'unavailable',
            reason: 'model_changed',
          },
        });
      }
    }
    if (event.type === 'compaction/start' || event.type === 'compaction/end') {
      this.hasProjection = false;
      this.resetBreakdown();
      this.publish({
        context: {
          used_tokens: null,
          window_tokens: this.window,
          used_percent: null,
          quality: 'unavailable',
          reason: 'compacting',
        },
      });
    }
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      if (event.type === 'assistant/message') this.accumulateAssistantMessage(data);
      const reading = dshAttemptReading(event);
      if (reading) {
        this.output += reading.output;
        this.duration += reading.duration;
        this.samples.add(reading.output, reading.duration);
      } else this.incomplete = true;
      const entryKey = Number.isSafeInteger(event.seq)
        ? `dsh:${event.seq}`
        : `dsh:${this.nativeTurn ?? 0}:${++this.usageSeq}`;
      const usageEntry = dshUsageEntry(event, entryKey, this.model);
      if (usageEntry) this.turnUsage.push(usageEntry);
      if (!this.hasProjection && object(data.usage) && count(data.usage.inputTokens)) {
        const usage = data.usage;
        // Native usage is disjoint. The last request is a reference until the meter catches up.
        const complete = [usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].every(
          count,
        );
        const used = complete
          ? usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
          : count(usage.totalTokens)
            ? usage.totalTokens
            : null;
        const breakdown = used !== null ? this.messageAcc.toBreakdown() : undefined;
        this.publish({
          context: {
            used_tokens: used,
            window_tokens: this.window,
            used_percent:
              used !== null && this.window !== null
                ? Math.min(100, (used / this.window) * 100)
                : null,
            quality: used === null ? 'unavailable' : 'estimated',
            ...(used === null ? { reason: 'not_reported' } : {}),
            ...(breakdown ? { breakdown } : {}),
          },
        });
      }
    }
    if (event.type === 'turn/end') this.finishTurn();
  }
  private takeUsageBatches(): DashboardUsageEntry[][] {
    const entries = this.turnUsage;
    this.turnUsage = [];
    const batches: DashboardUsageEntry[][] = [];
    for (let i = 0; i < entries.length; i += 64) batches.push(entries.slice(i, i + 64));
    return batches;
  }
  finishTurn() {
    if (this.finished) return;
    this.finished = true;
    if (this.pendingContext) this.publish({ context: this.pendingContext }, true);
    const usageBatches = this.takeUsageBatches();
    for (let i = 0; i < usageBatches.length - 1; i++) {
      this.publish({ usage: { entries: usageBatches[i] } });
    }
    const tailUsage = usageBatches.at(-1);
    const available =
      !this.incomplete && this.duration > 0 && count(this.output) && count(this.duration);
    this.publish({
      speed: {
        tokens_per_second: available ? this.output / (this.duration / 1000) : null,
        output_tokens: available ? this.output : null,
        duration_ms: available ? this.duration : null,
        quality: available ? 'estimated' : 'unavailable',
        phase: 'complete',
        basis: 'generation',
      },
      ...(tailUsage ? { usage: { entries: tailUsage } } : {}),
    });
  }
  close() {
    if (!this.finished) {
      const usageBatches = this.takeUsageBatches();
      for (let i = 0; i < usageBatches.length - 1; i++) {
        this.publish({ usage: { entries: usageBatches[i] } });
      }
      const tailUsage = usageBatches.at(-1);
      this.publish({
        speed: {
          tokens_per_second: null,
          output_tokens: null,
          duration_ms: null,
          quality: 'unavailable',
          phase: 'idle',
          basis: 'generation',
        },
        ...(tailUsage ? { usage: { entries: tailUsage } } : {}),
      });
    }
    this.closed = true;
    clearTimeout(this.contextTimer);
    this.pendingContext = undefined;
    this.turnUsage = [];
  }
}

/** Optional read-only plugin: loading a meter must never become an SDK startup dependency. */
export const dshDashboardPluginSource = String.raw`
export const name = 'crossnode-dashboard';
export const inject = ['loader', 'sessionProjections'];
export function apply(ctx) {
  let disposed = false, loading = false, attempted = false, meterFiber;
  let flushTimer, importTimer;
  const sessions = new Map();
  const changedRoutes = new Set();
  const routes = new Map();
  const finite = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const send = (session, context) => {
    if (!disposed) process.stdout.write(JSON.stringify({ jsonrpc:'2.0', method:'crossnode/dashboardContext',
      params:{sessionId:String(session.id), context} }) + '\n');
  };
  const sample = session => {
    try {
      const meter = ctx.get('tokenMeter');
      if (!meter) return;
      const info = session.requestContext?.();
      const window = finite(info?.contextWindow) && info.contextWindow > 0 ? info.contextWindow : null;
      const value = ctx.get('sessionProjections')?.snapshot(session, ['contextPressure'])?.values?.contextPressure;
      if (!changedRoutes.has(String(session.id)) && finite(value?.projectedTokens)) {
        send(session, { used_tokens:value.projectedTokens, window_tokens:window,
          quality:value.projectedTokens === value.pressureTokens ? 'reported' : 'estimated' });
      } else {
        const measured = meter.measure(session);
        if (finite(measured?.totalTokens)) send(session, {used_tokens:measured.totalTokens, window_tokens:window, quality:'estimated'});
      }
    } catch { /* Version mismatches affect metrics only. */ }
  };
  const flush = () => {
    flushTimer = undefined;
    for (const session of sessions.values()) sample(session);
    sessions.clear();
  };
  const loadMeter = () => {
    if (attempted || ctx.get('tokenMeter')) return;
    attempted = true; loading = true;
    const timeout = new Promise((_, reject) => { importTimer = setTimeout(() => reject(new Error('timeout')), 2000); importTimer.unref?.(); });
    Promise.race([Promise.resolve().then(() => ctx.get('loader').import('@deepseek-ai/dsh-token-meter')), timeout])
      .then(async module => {
        if (disposed || !loading || ctx.get('tokenMeter')) return;
        meterFiber = ctx.plugin(ctx.get('loader').unwrapExports(module), {});
        await Promise.race([meterFiber.await(), timeout]);
        if (!disposed) flush();
      }).catch(() => { try { Promise.resolve(meterFiber?.dispose()).catch(() => {}); } catch {} })
      .finally(() => { loading = false; clearTimeout(importTimer); });
  };
  ctx.on('session/event', (session, event) => {
    if (disposed || !session || !event) return;
    if (!['user/message','assistant/message','assistant/attempt','request/context','tool/result','compaction/start','compaction/end','compaction/prune','turn/end'].includes(event.type)) return;
    const id = String(session.id);
    if (event.type === 'request/context') {
      const route = String(event.data?.provider) + ':' + String(event.data?.model);
      if (routes.has(id) && routes.get(id) !== route) changedRoutes.add(id);
      if (routes.size >= 32 && !routes.has(id)) { const old = routes.keys().next().value; routes.delete(old); changedRoutes.delete(old); }
      routes.set(id, route);
    }
    if (event.type === 'assistant/message') changedRoutes.delete(id);
    if (event.type === 'compaction/start') {
      send(session, {used_tokens:null,window_tokens:session.requestContext?.()?.contextWindow ?? null,reason:'compacting'});
      return;
    }
    if (sessions.size >= 32 && !sessions.has(id)) sessions.delete(sessions.keys().next().value);
    sessions.set(id, session);
    loadMeter();
    if (event.type === 'turn/end' && ctx.get('tokenMeter')) {
      sample(session); sessions.delete(id);
      if (!sessions.size) { clearTimeout(flushTimer); flushTimer = undefined; }
      return;
    }
    if (!flushTimer) { flushTimer = setTimeout(flush, 350); flushTimer.unref?.(); }
  });
  ctx.on('dispose', () => {
    disposed = true; loading = false;
    clearTimeout(flushTimer); clearTimeout(importTimer);
    sessions.clear(); routes.clear(); changedRoutes.clear();
    try { Promise.resolve(meterFiber?.dispose()).catch(() => {}); } catch {}
  });
}
`;

export { DshBalanceReader, officialDeepSeekBalanceRoute } from './quota-dsh.ts';
