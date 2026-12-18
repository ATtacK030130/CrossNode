import type {
  DashboardContext,
  DashboardContextBreakdown,
  DashboardSpeed,
  DashboardUpdate,
  DashboardUsageEntry,
} from '../../contracts/src/dashboard.ts';
import { performance } from 'node:perf_hooks';
import { SpeedSamples } from './dashboard-speed-samples.ts';
import {
  AntigravityTranscriptBreakdownTracker,
  TurnMessageAccumulator,
} from './context-breakdown-parsers.ts';

const object = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const positive = (value: unknown): value is number => count(value) && value > 0;

/** ACP `usage_update` ({used,size}) is agy's own context accounting. Numbers only. */
export function antigravityContextSnapshot(update: unknown): DashboardContext | undefined {
  if (!object(update) || update.sessionUpdate !== 'usage_update') return;
  const used = count(update.used) ? update.used : null;
  const window = positive(update.size) ? update.size : null;
  return {
    used_tokens: used,
    window_tokens: window,
    used_percent: used !== null && window !== null ? Math.min(100, (used / window) * 100) : null,
    quality: used === null ? 'unavailable' : 'reported',
    ...(used === null ? { reason: 'not_reported' as const } : {}),
  };
}

/** PromptResponse.usage.outputTokens already includes thoughtTokens (verified on ACP 1.5.9). */
export function antigravityOutputTokens(result: unknown): number | undefined {
  if (!object(result) || !object(result.usage)) return;
  return count(result.usage.outputTokens) ? result.usage.outputTokens : undefined;
}

export function antigravityUsageEntry(
  result: unknown,
  entryKey: string,
  model?: string,
): DashboardUsageEntry | undefined {
  if (!object(result) || !object(result.usage)) return;
  const u = result.usage;
  const rawInput = count(u.inputTokens) ? u.inputTokens : 0;
  const cacheRead = count(u.cachedReadTokens) ? u.cachedReadTokens : 0;
  const cacheWrite = count(u.cachedWriteTokens) ? u.cachedWriteTokens : 0;
  const output = count(u.outputTokens) ? u.outputTokens : 0;
  const reasoning = count(u.thoughtTokens) ? Math.min(u.thoughtTokens, output || u.thoughtTokens) : 0;
  const rawTotal = count(u.totalTokens) ? u.totalTokens : null;
  let input: number;
  if (rawTotal !== null && rawInput + cacheRead + cacheWrite + output === rawTotal) {
    input = rawInput;
  } else {
    // ACP / Gemini promptTokenCount (inputTokens) normally includes cached tokens.
    input = Math.max(0, rawInput - cacheRead - cacheWrite);
  }
  const sum = input + cacheRead + cacheWrite + output;
  const total = rawTotal !== null && rawTotal >= sum ? rawTotal : sum;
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

const idle = (phase: DashboardSpeed['phase']): DashboardSpeed => ({
  tokens_per_second: null, output_tokens: null, duration_ms: null,
  quality: 'unavailable', phase, basis: 'generation',
});

/**
 * Fast, dependency-free token estimator for mid-turn Antigravity speed previews.
 * Never retains or emits input text; calibrated at turn end against ACP PromptResponse.usage.
 */
export function estimateAntigravityTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  let whitespace = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      whitespace++;
    } else {
      other++;
    }
  }
  return cjk * 0.75 + other * 0.30 + whitespace * 0.12;
}

/** Bounded numeric token estimator for tool_call rawInput/args. Never emits raw payload content. */
export function estimateAntigravityPayloadTokens(value: unknown, charBudget = 262_144): number {
  const budget = { remaining: charBudget };
  const walk = (node: unknown, depth: number): number => {
    if (node === null || node === undefined || depth > 12 || budget.remaining <= 0) return 0;
    if (typeof node === 'string') {
      if (!node.length) return 0;
      const sampleLen = Math.min(node.length, budget.remaining);
      budget.remaining -= sampleLen;
      if (sampleLen === node.length) return estimateAntigravityTextTokens(node);
      const sampled = estimateAntigravityTextTokens(node.slice(0, sampleLen));
      return sampled + (node.length - sampleLen) * 0.28;
    }
    if (typeof node === 'number' || typeof node === 'boolean') return 1.5;
    if (Array.isArray(node)) {
      let total = 1;
      for (let i = 0; i < node.length && budget.remaining > 0; i++) {
        total += 0.5 + walk(node[i], depth + 1);
      }
      return total;
    }
    if (typeof node === 'object') {
      let total = 2;
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        if (budget.remaining <= 0) break;
        const keyLen = Math.min(key.length, budget.remaining);
        budget.remaining -= keyLen;
        total += estimateAntigravityTextTokens(key.slice(0, keyLen)) + 1.5 + walk(child, depth + 1);
      }
      return total;
    }
    return 0;
  };
  return walk(value, 0);
}

const chunkText = (update: Record<string, any>): string => {
  if (object(update.content) && update.content.type === 'text' && typeof update.content.text === 'string') {
    return update.content.text;
  }
  return typeof update.text === 'string' ? update.text : '';
};

const roundTokens = (value: number): number => Math.max(1, Math.round(value));

const hasNonEmptyPayload = (value: unknown): boolean => {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (object(value)) return Object.keys(value).length > 0;
  return true;
};

function breakdownMessageTokens(breakdown: DashboardContextBreakdown | undefined): number {
  if (!breakdown) return 0;
  const msgCat = breakdown.categories.find(c => c.id === 'messages');
  return msgCat ? msgCat.tokens : 0;
}

function pickRicherBreakdown(
  a: DashboardContextBreakdown | undefined,
  b: DashboardContextBreakdown | undefined,
): DashboardContextBreakdown | undefined {
  if (!a) return b;
  if (!b) return a;
  return breakdownMessageTokens(a) >= breakdownMessageTokens(b) ? a : b;
}

/**
 * agy reports official output tokens once per prompt (PromptResponse.usage), not per model call.
 * During an active turn we estimate per-segment output from streamed thought/message chunks and
 * tool_call payloads so live tok/s and the sparkline refresh continuously; when the turn finishes
 * (or cancels with official usage) we recalibrate every segment in place using the official total.
 */
const STREAMING_KEEPALIVE_MS = 10_000;
const LIVE_PUBLISH_INTERVAL_MS = 1_500;
const LIVE_MIN_DURATION_MS = 400;
const LIVE_MIN_ESTIMATED_TOKENS = 8;
const SAMPLE_MIN_DURATION_MS = 100;
const SAMPLE_MIN_ESTIMATED_TOKENS = 4;
const PURE_TOOL_MIN_TOKENS = 80;
const PURE_TOOL_MIN_DURATION_MS = 400;
const POST_STREAM_TAIL_CAP_MS = 2_000;
const MIN_CALIBRATION_FACTOR = 0.5;
const MAX_CALIBRATION_FACTOR = 2.0;

interface ActiveSegment {
  startMono: number;
  lastChunkMono: number;
  chunkCount: number;
  rawTokens: number;
  sampleAt?: number;
}

interface TurnSegment {
  durationMs: number;
  rawEstimatedTokens: number;
  estimatedTokens: number;
  sampleAt?: number;
  pureTool?: boolean;
}

export class AntigravityDashboardCollector {
  private sessionId?: string;
  private activeSegment?: ActiveSegment;
  private turnSegments: TurnSegment[] = [];
  private duration = 0;
  private estimatedOutput = 0;
  private activeTools = new Set<string>();
  private seenToolTokens = new Map<string, number>();
  private idleSinceMono?: number;
  private fallbackToolDuration = 0;
  private inTurn = false;
  private closed = false;
  private logsDirResolver?: (sessionId: string) => string | undefined;
  private transcriptTracker = new AntigravityTranscriptBreakdownTracker();
  private messageAcc = new TurnMessageAccumulator();
  private latestTranscriptBreakdown?: DashboardContextBreakdown;
  private lastContext?: DashboardContext;
  private lastContextKey?: string;
  private lastBreakdownKey?: string;
  private seenToolCallPayloadIds = new Set<string>();
  private seenToolResultPayloadIds = new Set<string>();
  private refreshInFlight = false;
  private refreshPending = false;
  private refreshGeneration = 0;
  private speedPhase?: DashboardSpeed['phase'];
  private lastStreamingPublishAt = -Infinity;
  private lastLivePublishMono = -Infinity;
  private turnCount = 0;
  private calibrationFactor = 1;
  private calibrationModel?: string;
  private samples = new SpeedSamples();
  private emit: (update: DashboardUpdate) => void;
  private model: () => string | undefined;
  private now: () => number;
  private monotonicNow: () => number;
  constructor(
    emit: (update: DashboardUpdate) => void,
    model: () => string | undefined,
    now?: () => number,
    monotonicNow?: () => number,
  ) {
    this.emit = emit; this.model = model;
    this.now = now ?? Date.now;
    // Use monotonic elapsed time in production so NTP/clock steps never distort tok/s.
    // Tests passing only a deterministic wall clock keep sharing it for elapsed deltas.
    this.monotonicNow = monotonicNow ?? now ?? (() => performance.now());
  }
  private publish(fields: Pick<DashboardUpdate, 'context' | 'speed' | 'usage'>) {
    if (this.closed) return;
    if (fields.speed) {
      this.speedPhase = fields.speed.phase;
      if (fields.speed.phase === 'streaming') this.lastStreamingPublishAt = this.monotonicNow();
      fields = { ...fields, speed: this.samples.attach(fields.speed) };
    }
    const model = this.model();
    try {
      this.emit({
        version: 1, provider: 'antigravity', observed_at: new Date(this.now()).toISOString(),
        ...(this.sessionId ? { native_session_id: this.sessionId } : {}),
        ...(model && model.length <= 200 ? { model } : {}),
        ...fields,
      });
    } catch { /* Metrics must never fail a model turn. */ }
  }
  private currentProgressSpeed(phase: DashboardSpeed['phase'], extraTokens = 0, extraDuration = 0): DashboardSpeed {
    const tokens = this.estimatedOutput + extraTokens;
    const duration = this.duration + extraDuration;
    if (tokens > 0 && duration > 0 && Number.isFinite(tokens / duration)) {
      return {
        tokens_per_second: tokens / (duration / 1000),
        output_tokens: roundTokens(tokens),
        duration_ms: duration,
        quality: 'estimated',
        phase,
        basis: 'generation',
      };
    }
    return idle(phase);
  }
  private upsertSegmentSample(sampleAt: number | undefined, tokens: number, durationMs: number): number | undefined {
    const rounded = roundTokens(tokens);
    if (sampleAt !== undefined) {
      this.samples.update(sampleAt, rounded, durationMs);
      return sampleAt;
    }
    return this.samples.add(rounded, durationMs, this.now());
  }
  private closeActiveSegment(endMono: number, isTurnEnd: boolean): boolean {
    const seg = this.activeSegment;
    this.activeSegment = undefined;
    if (!seg) return false;
    let effectiveEnd = endMono;
    if (isTurnEnd && seg.chunkCount >= 2 && endMono - seg.lastChunkMono > POST_STREAM_TAIL_CAP_MS) {
      effectiveEnd = seg.lastChunkMono;
    }
    const segDuration = Math.max(0, effectiveEnd - seg.startMono);
    if (segDuration <= 0) return false;
    this.duration += segDuration;
    const segEst = seg.rawTokens * this.calibrationFactor;
    let sampleAt = seg.sampleAt;
    if (segEst > 0) {
      this.estimatedOutput += segEst;
      if (sampleAt !== undefined || (segDuration >= SAMPLE_MIN_DURATION_MS && segEst >= SAMPLE_MIN_ESTIMATED_TOKENS)) {
        sampleAt = this.upsertSegmentSample(sampleAt, segEst, segDuration);
      }
    }
    this.turnSegments.push({
      durationMs: segDuration,
      rawEstimatedTokens: seg.rawTokens,
      estimatedTokens: segEst,
      sampleAt,
    });
    return sampleAt !== undefined;
  }
  private measureToolCallDelta(update: Record<string, any>): number {
    const toolCallId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
    const nameStr = typeof update.name === 'string' && update.name
      ? update.name
      : typeof update.title === 'string' && update.title
        ? update.title
        : '';
    const payload = update.rawInput ?? update.args;
    const base = nameStr ? 8 + estimateAntigravityTextTokens(nameStr) : 0;
    const payloadTokens = payload !== undefined ? estimateAntigravityPayloadTokens(payload) : 0;
    const measured = base + payloadTokens;
    if (measured <= 0) return 0;
    if (!toolCallId) return measured;
    const previous = this.seenToolTokens.get(toolCallId) ?? 0;
    const next = Math.max(previous, measured);
    this.seenToolTokens.set(toolCallId, next);
    return next - previous;
  }
  private foldIntoLatestSegment(rawDelta: number): boolean {
    const latest = this.turnSegments.at(-1);
    if (!latest || rawDelta <= 0) return false;
    const estDelta = rawDelta * this.calibrationFactor;
    latest.rawEstimatedTokens += rawDelta;
    latest.estimatedTokens += estDelta;
    this.estimatedOutput += estDelta;
    if (
      latest.sampleAt !== undefined ||
      (latest.durationMs >= SAMPLE_MIN_DURATION_MS && latest.estimatedTokens >= SAMPLE_MIN_ESTIMATED_TOKENS)
    ) {
      latest.sampleAt = this.upsertSegmentSample(latest.sampleAt, latest.estimatedTokens, latest.durationMs);
      return true;
    }
    return false;
  }
  private calibrateWithOfficialOutput(output: number, totalDuration: number) {
    const estTotal = this.turnSegments.reduce((sum, seg) => sum + seg.estimatedTokens, 0);
    const hasSampledSegment = this.turnSegments.some(seg => seg.sampleAt !== undefined);
    if (this.turnSegments.length > 0 && estTotal > 0 && hasSampledSegment) {
      const estimatedDuration = this.turnSegments.reduce(
        (sum, seg) => (seg.estimatedTokens > 0 ? sum + seg.durationMs : sum),
        0,
      );
      const fallbackRate = estimatedDuration > 0 ? estTotal / estimatedDuration : 0;
      const weights = this.turnSegments.map(seg =>
        seg.estimatedTokens > 0 ? seg.estimatedTokens : seg.durationMs * fallbackRate,
      );
      const weightTotal = weights.reduce((sum, w) => sum + w, 0);
      if (weightTotal > 0) {
        let updatedAny = false;
        for (let i = 0; i < this.turnSegments.length; i++) {
          const seg = this.turnSegments[i]!;
          const calibratedTokens = (output * weights[i]!) / weightTotal;
          if (seg.sampleAt !== undefined && seg.durationMs > 0 && calibratedTokens > 0) {
            if (this.samples.update(seg.sampleAt, roundTokens(calibratedTokens), seg.durationMs)) {
              updatedAny = true;
            }
          }
        }
        const rawTotal = this.turnSegments.reduce((sum, seg) => sum + seg.rawEstimatedTokens, 0);
        const allMeasured = this.turnSegments.every(seg => !seg.pureTool && seg.rawEstimatedTokens > 0);
        if (allMeasured && rawTotal >= 50 && output >= 50) {
          const observedRatio = Math.min(
            MAX_CALIBRATION_FACTOR,
            Math.max(MIN_CALIBRATION_FACTOR, output / rawTotal),
          );
          this.calibrationFactor = this.calibrationFactor * 0.5 + observedRatio * 0.5;
        }
        if (updatedAny) return;
      }
    }
    this.samples.add(output, totalDuration, this.now());
  }
  setLogsDirResolver(resolver: ((sessionId: string) => string | undefined) | undefined) {
    this.logsDirResolver = resolver;
  }
  observeUserPrompt(text: string, attachmentCount?: number) {
    if (this.closed) return;
    this.messageAcc.addUserText(text);
    this.messageAcc.addAttachmentCount(attachmentCount ?? 0);
  }
  onCompacted() {
    this.refreshGeneration++;
    this.transcriptTracker.onCompacted();
    this.messageAcc.reset();
    this.latestTranscriptBreakdown = undefined;
    this.lastBreakdownKey = undefined;
    this.lastContextKey = undefined;
    this.seenToolCallPayloadIds.clear();
    this.seenToolResultPayloadIds.clear();
  }
  setSession(sessionId: string | undefined) {
    if (!sessionId) return;
    if (this.sessionId && this.sessionId !== sessionId) {
      this.refreshGeneration++;
      this.transcriptTracker.reset(sessionId);
      this.messageAcc.reset();
      this.latestTranscriptBreakdown = undefined;
      this.lastContext = undefined;
      this.lastContextKey = undefined;
      this.lastBreakdownKey = undefined;
      this.seenToolCallPayloadIds.clear();
      this.seenToolResultPayloadIds.clear();
    }
    this.sessionId = sessionId;
  }
  private recordToolCallPayload(update: Record<string, any>, toolCallId: string | undefined) {
    const payload = hasNonEmptyPayload(update.rawInput)
      ? update.rawInput
      : hasNonEmptyPayload(update.args)
        ? update.args
        : undefined;
    if (payload === undefined) return;
    if (toolCallId) {
      if (this.seenToolCallPayloadIds.has(toolCallId)) return;
      this.seenToolCallPayloadIds.add(toolCallId);
    }
    const name = typeof update.name === 'string' && update.name
      ? update.name
      : typeof update.title === 'string' && update.title
        ? update.title
        : '';
    this.messageAcc.addToolCallPayload(name ? { name, input: payload } : payload);
  }
  private recordToolResultPayload(update: Record<string, any>, toolCallId: string | undefined) {
    const output = hasNonEmptyPayload(update.rawOutput)
      ? update.rawOutput
      : hasNonEmptyPayload(update.content)
        ? update.content
        : undefined;
    if (output === undefined) return;
    if (toolCallId) {
      if (this.seenToolResultPayloadIds.has(toolCallId)) return;
      this.seenToolResultPayloadIds.add(toolCallId);
    }
    this.messageAcc.addToolResultPayload(output);
  }
  private scheduleTranscriptRefresh() {
    if (this.closed || !this.logsDirResolver || !this.sessionId) return;
    const sessionId = this.sessionId;
    let logsDir: string | undefined;
    try {
      logsDir = this.logsDirResolver(sessionId);
    } catch {
      return;
    }
    if (!logsDir) return;
    if (this.refreshInFlight) {
      this.refreshPending = true;
      return;
    }
    this.refreshInFlight = true;
    const gen = this.refreshGeneration;
    void this.transcriptTracker
      .refresh(logsDir, sessionId)
      .then((refreshed) => {
        if (this.closed || this.sessionId !== sessionId || this.refreshGeneration !== gen) return;
        if (refreshed) {
          this.latestTranscriptBreakdown = refreshed;
          const best = pickRicherBreakdown(this.latestTranscriptBreakdown, this.messageAcc.toBreakdown());
          if (best && this.lastContext && this.lastContext.used_tokens !== null) {
            const nextBreakdownKey = JSON.stringify(best);
            if (nextBreakdownKey !== this.lastBreakdownKey) {
              const nextContext: DashboardContext = {
                ...this.lastContext,
                breakdown: best,
              };
              this.lastBreakdownKey = nextBreakdownKey;
              this.lastContextKey = JSON.stringify(nextContext);
              this.publish({ context: nextContext });
            }
          }
        }
      })
      .catch(() => {
        /* Context breakdown parsing must never fail a runtime turn. */
      })
      .finally(() => {
        this.refreshInFlight = false;
        if (this.refreshPending && !this.closed) {
          this.refreshPending = false;
          this.scheduleTranscriptRefresh();
        }
      });
  }
  beginTurn(sessionId: string | undefined) {
    this.setSession(sessionId);
    const model = this.model();
    if (model && this.calibrationModel && model !== this.calibrationModel) {
      this.calibrationFactor = 1;
    }
    if (model) this.calibrationModel = model;
    this.turnCount++;
    this.activeSegment = undefined;
    this.turnSegments = [];
    this.duration = 0;
    this.estimatedOutput = 0;
    this.activeTools.clear();
    this.seenToolTokens.clear();
    this.seenToolCallPayloadIds.clear();
    this.seenToolResultPayloadIds.clear();
    this.idleSinceMono = this.monotonicNow();
    this.fallbackToolDuration = 0;
    this.inTurn = true;
    this.speedPhase = undefined;
    this.lastStreamingPublishAt = -Infinity;
    this.lastLivePublishMono = -Infinity;
    this.publish({ speed: idle('streaming') });
  }
  /** Observes one ACP session/update payload. */
  observe(update: unknown) {
    if (this.closed || !object(update)) return;
    const kind = update.sessionUpdate;
    if (kind === 'usage_update') {
      const baseContext = antigravityContextSnapshot(update);
      if (!baseContext) return;
      this.lastContext = baseContext;
      const breakdown =
        baseContext.used_tokens !== null
          ? pickRicherBreakdown(this.latestTranscriptBreakdown, this.messageAcc.toBreakdown())
          : undefined;
      const context: DashboardContext = breakdown ? { ...baseContext, breakdown } : baseContext;
      const key = JSON.stringify(context);
      if (key !== this.lastContextKey) {
        this.lastContextKey = key;
        this.lastBreakdownKey = breakdown ? JSON.stringify(breakdown) : undefined;
        this.publish({ context });
      }
      if (baseContext.used_tokens !== null) {
        this.scheduleTranscriptRefresh();
      }
      return;
    }
    if (!this.inTurn) return;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const mono = this.monotonicNow();
      const text = chunkText(update);
      if (text) this.messageAcc.addAssistantText(text);
      const rawDelta = estimateAntigravityTextTokens(text);
      if (!this.activeSegment) {
        this.activeSegment = { startMono: mono, lastChunkMono: mono, chunkCount: 1, rawTokens: rawDelta };
      } else {
        this.activeSegment.lastChunkMono = mono;
        this.activeSegment.chunkCount++;
        this.activeSegment.rawTokens += rawDelta;
      }
      const segDuration = Math.max(0, mono - this.activeSegment.startMono);
      const segEst = this.activeSegment.rawTokens * this.calibrationFactor;
      if (segDuration >= LIVE_MIN_DURATION_MS && segEst >= LIVE_MIN_ESTIMATED_TOKENS) {
        if (
          this.activeSegment.sampleAt === undefined ||
          this.speedPhase !== 'streaming' ||
          mono - this.lastLivePublishMono >= LIVE_PUBLISH_INTERVAL_MS
        ) {
          this.activeSegment.sampleAt = this.upsertSegmentSample(this.activeSegment.sampleAt, segEst, segDuration);
          this.lastLivePublishMono = mono;
          this.publish({ speed: this.currentProgressSpeed('streaming', segEst, segDuration) });
        }
        return;
      }
      if (this.speedPhase !== 'streaming' || mono - this.lastStreamingPublishAt >= STREAMING_KEEPALIVE_MS) {
        this.publish({ speed: this.currentProgressSpeed('streaming') });
      }
    } else if (kind === 'tool_call') {
      const mono = this.monotonicNow();
      const toolCallId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
      const terminal = update.status === 'completed' || update.status === 'failed' || update.status === 'cancelled';
      this.recordToolCallPayload(update, toolCallId);
      if (terminal) {
        this.recordToolResultPayload(update, toolCallId);
      }
      const wasToolsIdle = this.activeTools.size === 0;
      const toolRawDelta = this.measureToolCallDelta(update);
      let sampleUpdated = false;
      if (this.activeSegment) {
        this.activeSegment.rawTokens += toolRawDelta;
        sampleUpdated = this.closeActiveSegment(mono, false);
      } else if (toolRawDelta > 0) {
        if (!wasToolsIdle && this.turnSegments.length > 0) {
          sampleUpdated = this.foldIntoLatestSegment(toolRawDelta);
        } else if (wasToolsIdle) {
          const gapMs = this.idleSinceMono !== undefined ? Math.max(0, mono - this.idleSinceMono) : 0;
          const estTool = toolRawDelta * this.calibrationFactor;
          if (estTool >= PURE_TOOL_MIN_TOKENS && gapMs >= PURE_TOOL_MIN_DURATION_MS) {
            this.duration += gapMs;
            this.estimatedOutput += estTool;
            const sampleAt = this.upsertSegmentSample(undefined, estTool, gapMs);
            this.turnSegments.push({
              durationMs: gapMs,
              rawEstimatedTokens: toolRawDelta,
              estimatedTokens: estTool,
              sampleAt,
              pureTool: true,
            });
            sampleUpdated = sampleAt !== undefined;
          } else if (gapMs > 0) {
            this.fallbackToolDuration += gapMs;
          }
        }
      }
      if (toolCallId) {
        if (terminal) {
          this.activeTools.delete(toolCallId);
          if (this.activeTools.size === 0) this.idleSinceMono = mono;
        } else {
          this.activeTools.add(toolCallId);
        }
      }
      if (sampleUpdated || this.samples.unsent || this.speedPhase !== 'idle') {
        this.publish({ speed: this.currentProgressSpeed('idle') });
      }
    } else if (kind === 'tool_call_update') {
      const mono = this.monotonicNow();
      const toolCallId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
      const terminal = update.status === 'completed' || update.status === 'failed' || update.status === 'cancelled';
      this.recordToolCallPayload(update, toolCallId);
      if (terminal) {
        this.recordToolResultPayload(update, toolCallId);
      }
      const toolRawDelta = this.measureToolCallDelta(update);
      let sampleUpdated = false;
      if (toolRawDelta > 0) {
        if (this.activeSegment) {
          this.activeSegment.rawTokens += toolRawDelta;
        } else if (toolCallId && this.activeTools.has(toolCallId) && this.turnSegments.length > 0) {
          sampleUpdated = this.foldIntoLatestSegment(toolRawDelta);
        }
      }
      if (toolCallId && terminal) {
        this.activeTools.delete(toolCallId);
        if (this.activeTools.size === 0) this.idleSinceMono = mono;
      }
      if (sampleUpdated) {
        this.publish({ speed: this.currentProgressSpeed(this.speedPhase ?? 'idle') });
      }
    }
  }
  private settleTurn(result: unknown, phase: 'complete' | 'idle') {
    if (!this.inTurn) return;
    this.inTurn = false;
    this.closeActiveSegment(this.monotonicNow(), true);
    const output = antigravityOutputTokens(result);
    let totalDuration = this.duration;
    if (totalDuration <= 0 && output !== undefined && output > 0 && this.fallbackToolDuration > 0) {
      totalDuration = this.fallbackToolDuration;
    }
    const officialAvailable = output !== undefined && output > 0 && totalDuration > 0;
    const usageEntry = antigravityUsageEntry(result, `antigravity:turn:${this.turnCount}`, this.model());
    if (officialAvailable) {
      this.calibrateWithOfficialOutput(output, totalDuration);
      this.publish({
        speed: {
          tokens_per_second: output / (totalDuration / 1000),
          output_tokens: output,
          duration_ms: totalDuration,
          quality: 'estimated',
          phase,
          basis: 'generation',
        },
        ...(usageEntry ? { usage: { entries: [usageEntry] } } : {}),
      });
    } else if (this.estimatedOutput > 0 && totalDuration > 0) {
      if (!this.turnSegments.some(seg => seg.sampleAt !== undefined)) {
        this.samples.add(roundTokens(this.estimatedOutput), totalDuration, this.now());
      }
      this.publish({
        speed: this.currentProgressSpeed(phase),
        ...(usageEntry ? { usage: { entries: [usageEntry] } } : {}),
      });
    } else {
      this.publish({
        speed: idle(phase),
        ...(usageEntry ? { usage: { entries: [usageEntry] } } : {}),
      });
    }
    this.scheduleTranscriptRefresh();
  }
  finishTurn(result: unknown) {
    this.settleTurn(result, 'complete');
  }
  abortTurn(result?: unknown) {
    this.settleTurn(result, 'idle');
  }
  close() { this.abortTurn(); this.closed = true; }
}
